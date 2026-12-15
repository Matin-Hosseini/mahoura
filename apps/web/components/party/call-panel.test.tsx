import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallClient } from './call-client';
import { CallPanel } from './call-panel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CallPanel lifecycle', () => {
  it('keeps the SFU client mounted when the Watch Party SSE connection reconnects', () => {
    const start = vi.spyOn(CallClient.prototype, 'start').mockResolvedValue(undefined);
    const stop = vi.spyOn(CallClient.prototype, 'stop').mockImplementation(() => undefined);
    const props = {
      path: '/api/party/rooms/550e8400-e29b-41d4-a716-446655440000',
      name: 'Owner',
      connected: true,
      maxParticipants: 8,
    };

    const view = render(<CallPanel {...props} />);
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Turn microphone on' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Share screen' })).toBeDisabled();

    view.rerender(<CallPanel {...props} connected={false} />);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();

    view.unmount();
    expect(stop).toHaveBeenCalledOnce();
  });
});
