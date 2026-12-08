import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallClient } from './call-client';
import { CallPanel } from './call-panel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CallPanel lifecycle', () => {
  it('keeps the WebRTC client alive when the room SSE connection reconnects', () => {
    const start = vi.spyOn(CallClient.prototype, 'start').mockImplementation(() => undefined);
    const stop = vi.spyOn(CallClient.prototype, 'stop').mockImplementation(() => undefined);
    const props = {
      path: '/api/party/rooms/room-id',
      host: true,
      name: 'Host',
      partner: 'Guest',
      partnerJoined: true,
      connected: true,
    };

    const view = render(<CallPanel {...props} />);
    expect(start).toHaveBeenCalledOnce();

    view.rerender(<CallPanel {...props} connected={false} />);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Turn microphone on' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toBeEnabled();

    view.unmount();
    expect(stop).toHaveBeenCalledOnce();
  });
});
