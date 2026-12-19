import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import DispatchScreen from '../components/DispatchScreen';
import MapHero from '../components/MapHero';
import ContactCard from '../components/ContactCard';

vi.mock('../components/RealMap', () => ({ default: () => <div className="rs-real-map"/> }));
vi.mock('../components/SOSButton', () => ({ default: () => <button>SOS</button> }));
vi.mock('../hooks/useLocation', () => ({}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => typeof fallback === 'string' ? fallback : key }),
  initReactI18next: { type: '3rdParty', init() {} },
}));

const services = [
  { category: 'hospital', name: 'Hospital', phone: '+1 (555) 0100' },
  { category: 'towing', name: 'Tow', phone: '555-0101' },
];

function dispatch(request, countryCode = 'IN') {
  return renderToStaticMarkup(
    <DispatchScreen open isCrash request={request} countryCode={countryCode}
      location={{ lat: 0, lon: 0 }} contacts={services}/>
  );
}

describe('Showcase emergency actions', () => {
  it('prioritises injury and distinguishes a composer from confirmed delivery', () => {
    const html = dispatch({ priority: true, injured: true, channel: 'sms' });
    expect(html).toContain('Check your messaging app');
    expect(html).toContain('0.0000');
    expect(html.match(/href="tel:[^"]+"/g)).toEqual([
      'href="tel:108"', 'href="tel:112"', 'href="tel:+15550100"',
    ]);
  });

  it('puts police first for a blocked road and offers direct calling without a contact', () => {
    const html = dispatch({ priority: true, blocked: true, injured: false });
    expect(html).not.toContain('No message sent');
    expect(html).toContain('No saved contacts');
    expect(html).toContain('href="tel:112"');
    expect(html.match(/href="tel:[^"]+"/)[0]).toBe('href="tel:100"');
    expect(html).toContain('href="tel:5550101"');
  });

  it('deduplicates shared emergency numbers', () => {
    expect(dispatch({}, 'US').match(/href="tel:911"/g)).toHaveLength(1);
  });

  it('offers directions without inventing a missing phone number', () => {
    const html = renderToStaticMarkup(<ContactCard contact={{ name: 'Clinic', lat: 1, lon: 2 }}/>);
    expect(html).toContain('destination=1,2');
    expect(html).not.toContain('href="tel:');
  });
});

it('places the toolbar and location above the map and keeps dialer links below it', () => {
  const html = renderToStaticMarkup(
    <MapHero contacts={[]} numbers={{ ambulance: '108', police: '100', fire: '101', general: '112' }}/>
  );
  const sections = ['rs-nav toolbar', 'rs-loc', 'rs-real-map', 'map-hero-dock', 'national-grid'];
  const positions = sections.map(name => html.indexOf('class="' + name + '"'));
  expect(positions.every(index => index >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(html).not.toMatch(/map-hero-top-fade|demo calls|demo-call-/i);
  expect(html.match(/href="tel:[0-9]+"/g)).toEqual([
    'href="tel:108"', 'href="tel:112"', // Persistent bar
    'href="tel:108"', 'href="tel:100"', 'href="tel:101"', 'href="tel:112"',
  ]);
});

it('shows the closest hospital even without a phone and distinguishes saved contacts from recipients', () => {
  const html = renderToStaticMarkup(
    <DispatchScreen open isCrash countryCode="IN" contacts={[
      { ...services[0], distance: 4 },
      { category: 'hospital', name: 'Closest', lat: 12, lon: 23, distance: 1.2 },
    ]} request={{ channel: 'wa', preStopSpeed: 54, contacts: [{ name: 'First' }, { name: 'Second' }] }}/>
  );
  expect(html).toContain('1.2 km');
  expect(html).toContain('54 km/h');
  expect(html).toContain('destination=12,23');
  expect(html.match(/Check WhatsApp/g)).toHaveLength(1);
  expect(html).toContain('Saved');
  expect(html).not.toMatch(/Received|SOS dispatched|has been notified/i);
});

it('keeps manual location SOS free of crash-only fields', () => {
  const html = renderToStaticMarkup(<DispatchScreen open countryCode="IN" contacts={services}/>);
  expect(html).not.toMatch(/Speed before stop|Elapsed|No message sent/);
  expect(html).toContain('Your circle');
});

it('never offers a hospital checked as unable to treat ahead of one that can', () => {
  const html = renderToStaticMarkup(
    <DispatchScreen open isCrash countryCode="IN" contacts={[
      { category: 'hospital', name: 'Near Clinic', phone: '5550111', distance: 1, capability: { status: 'cannot_treat' } },
      { category: 'hospital', name: 'Trauma Centre', phone: '5550122', distance: 9, capability: { status: 'can_treat' } },
    ]}/>
  );
  expect(html).toContain('Trauma Centre');
  expect(html).not.toContain('Near Clinic');
});
