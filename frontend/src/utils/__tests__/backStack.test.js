import { describe, it, expect, vi } from 'vitest';
import { handleBack, pushBackHandler } from '../backStack';

const actions = () => ({ goBack: vi.fn(), minimize: vi.fn() });

describe('Android Back button', () => {
  it('closes the most recently opened screen first', () => {
    const first = vi.fn();
    const second = vi.fn();
    const removeFirst = pushBackHandler(first);
    const removeSecond = pushBackHandler(second);
    const a = actions();

    handleBack(true, a);
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(a.goBack).not.toHaveBeenCalled();

    removeSecond();
    handleBack(true, a);
    expect(first).toHaveBeenCalledOnce();
    removeFirst();
  });

  it('goes back a page when nothing is open', () => {
    const a = actions();
    handleBack(true, a);
    expect(a.goBack).toHaveBeenCalledOnce();
    expect(a.minimize).not.toHaveBeenCalled();
  });

  it('minimises, never closes, on the first page', () => {
    const a = actions();
    handleBack(false, a);
    expect(a.minimize).toHaveBeenCalledOnce();
    expect(a.goBack).not.toHaveBeenCalled();
  });
});
