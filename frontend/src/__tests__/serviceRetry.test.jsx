// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRetryWhenReady } from '../hooks/useServiceSearch';

let status;
let notify;
vi.mock('../utils/backendWarmup', () => ({
  subscribeBackendStatus: (handler) => {
    notify = handler;
    handler(status);
    return () => { notify = null; };
  },
}));

let root;
let retry;
function Probe({ stuck }) {
  useRetryWhenReady(stuck, () => retry());
  return null;
}
const show = (stuck) => act(() => root.render(<Probe stuck={stuck} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  retry = vi.fn();
  status = 'warming';
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('searches again when the sleeping server wakes after the first search failed', () => {
  show(true);
  expect(retry).not.toHaveBeenCalled();
  act(() => notify('ready'));
  expect(retry).toHaveBeenCalledOnce();
});

it('retries once, not in a loop, when the server woke before the search gave up', () => {
  status = 'ready';
  show(false);
  expect(retry).not.toHaveBeenCalled();
  show(true);
  show(true);
  expect(retry).toHaveBeenCalledOnce();
});

it('stays quiet once live results are shown', () => {
  show(false);
  expect(notify?.('ready')).toBeUndefined();
  expect(retry).not.toHaveBeenCalled();
});
