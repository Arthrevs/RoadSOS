import { describe, expect, it } from 'vitest';
import { buildDispatchText } from '../speechUtils';

const at = { landmark: 'NH37', lat: 26.75, lon: 94.2, plusCode: '' };

describe('buildDispatchText', () => {
  it('claims nothing about injuries or traffic when nobody has answered', () => {
    const text = buildDispatchText(at);
    expect(text).not.toMatch(/injur|blocking|minor/i);
    expect(text).toContain('Road accident at NH37.');
    expect(text).toContain('Please send emergency services immediately.');
  });

  it('still reports answers the user gave', () => {
    expect(buildDispatchText({ ...at, injured: true, blocking: false }))
      .toContain('Injured persons on scene. Vehicle is not blocking traffic.');
    expect(buildDispatchText({ ...at, injured: false, blocking: false }))
      .toContain('Minor incident.');
  });
});
