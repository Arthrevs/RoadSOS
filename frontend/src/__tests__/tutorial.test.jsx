// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TutorialOverlay from '../components/TutorialOverlay';
import '../i18n';

// jsdom does not implement the native dialog API.
HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };

let root;
let container;
const complete = vi.fn();
const click = selector => act(() => container.querySelector(selector).click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  complete.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(<TutorialOverlay emergencyNumber="112" onComplete={complete} />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('opens on the tour chooser, supports Back and skips once', () => {
  expect(document.activeElement.id).toBe('tour-title');
  expect(container.querySelectorAll('.rs-tour-choice')).toHaveLength(2);
  click('.rs-tour-choice');
  click('footer button');
  expect(document.activeElement.id).toBe('tour-title');
  click('header button');
  expect(complete).toHaveBeenCalledTimes(1);
});

it.each([[1, 4], [2, 9]])('completes tour %i without live emergency actions', (choice, count) => {
  click(`.rs-tour-choice:nth-of-type(${choice})`);
  for (let i = 1; i <= count; i++) {
    expect(document.activeElement.id).toBe('tour-title');
    expect(container.querySelector('h2 small').textContent).toBe(`${i} of ${count}`);
    expect(container.querySelector('section p').textContent).not.toContain('guide.');
    expect(container.querySelector('section a, section button')).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    click('.rs-tour-next');
  }
  expect(complete).toHaveBeenCalledTimes(1);
});
