import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CallDeviceSettings } from './call-device-settings';
import { emptyDevices, listDeviceOptions } from './call-devices';

describe('CallDeviceSettings', () => {
  const options = listDeviceOptions([
    { kind: 'audioinput', deviceId: 'mic', label: 'Desk microphone' },
    { kind: 'audiooutput', deviceId: 'speaker', label: 'Headphones' },
  ]);

  it('offers local input choices and disables unsupported speaker routing', () => {
    const onSelect = vi.fn();
    const onRefresh = vi.fn();
    const { container } = render(
      <CallDeviceSettings
        devices={{ ...emptyDevices, options, status: 'ready' }}
        disabled={false}
        onSelect={onSelect}
        onRefresh={onRefresh}
      />,
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('Device settings are missing.');
    details.open = true;
    expect(screen.getByLabelText('Lounge audio output')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'mic' } });
    expect(onSelect).toHaveBeenCalledWith('audioinput', 'mic');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh devices' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('shows a removed device and prevents edits during an in-flight switch', () => {
    const { container } = render(
      <CallDeviceSettings
        devices={{
          ...emptyDevices,
          options,
          status: 'ready',
          outputSupported: true,
          pending: 'audioinput',
          selected: { ...emptyDevices.selected, audioinput: 'removed-mic' },
        }}
        disabled={false}
        onSelect={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('Device settings are missing.');
    details.open = true;
    expect(screen.getByText('Selected device unavailable')).toBeInTheDocument();
    expect(screen.getByLabelText('Microphone')).toBeDisabled();
    expect(screen.getByLabelText('Lounge audio output')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Switching device');
  });
});
