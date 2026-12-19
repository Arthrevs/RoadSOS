// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import MapHero from '../components/MapHero';
import { handleBack } from '../utils/backStack';

vi.mock('../components/RealMap', () => ({
  default: React.forwardRef(({ route, onRouteTo }, ref) => (
    <button data-route={route ? 'open' : 'closed'} onClick={() => onRouteTo({lat: 1, lon: 2})} />
  )),
}));
vi.mock('../components/ManualLocationModal', () => ({
  default: ({ open }) => open ? <div data-manual /> : null,
}));
vi.mock('../components/SOSButton', () => ({ default: () => null }));
vi.mock('../utils/backendWarmup', () => ({ subscribeBackendStatus: () => () => {} }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));

it('Back closes Pilot overlays before routes, then returns to Android navigation', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const actions = { goBack: vi.fn(), minimize: vi.fn() };
  const tap = selector => act(() => host.querySelector(selector).click());
  const back = () => act(() => handleBack(true, actions));
  try {
    act(() => root.render(<MapHero contacts={[]} />));
    tap('[data-route]');
    tap('.rescue-bar button');
    expect(host.querySelector('.emergency-mode')).toBeTruthy();
    back();
    expect(host.querySelector('.emergency-mode')).toBeNull();
    expect(host.querySelector('[data-route="open"]')).toBeTruthy();
    tap('.rs-nav button');
    back();
    expect(host.querySelector('.rs-sidebar-overlay')).toBeNull();
    tap('.rs-nav button');
    act(() => Array.from(host.querySelectorAll('.menu-item'))
      .find(b => b.textContent.includes('sidebar.manual_location')).click());
    expect(host.querySelector('[data-manual]')).toBeTruthy();
    back();
    expect(host.querySelector('[data-manual]')).toBeNull();
    back();
    expect(host.querySelector('[data-route="closed"]')).toBeTruthy();
    expect(actions.goBack).not.toHaveBeenCalled();
    back();
    expect(actions.goBack).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
