import { describe, expect, it } from 'vitest';
import { deviceFailure, listDeviceOptions } from './call-devices';

describe('call device options', () => {
  it('keeps the default, deduplicates IDs and supplies readable labels', () => {
    const result = listDeviceOptions([
      { kind: 'audioinput', deviceId: 'default', label: 'Default microphone' },
      { kind: 'audioinput', deviceId: 'usb', label: 'USB microphone' },
      { kind: 'audioinput', deviceId: 'usb', label: 'Duplicate' },
      { kind: 'videoinput', deviceId: 'video', label: '' },
      { kind: 'audiooutput', deviceId: '', label: '' },
    ]);

    expect(result.audioinput).toEqual([
      { id: 'default', label: 'System default' },
      { id: 'usb', label: 'USB microphone' },
    ]);
    expect(result.videoinput).toContainEqual({ id: 'video', label: 'Camera 1' });
    expect(result.audiooutput).toEqual([{ id: 'default', label: 'System default' }]);
  });

  it('provides actionable permission and device errors', () => {
    expect(deviceFailure(new DOMException('Denied', 'NotAllowedError'))).toContain('permission');
    expect(deviceFailure(new DOMException('Missing', 'NotFoundError'))).toContain('unavailable');
    expect(deviceFailure(new DOMException('Busy', 'NotReadableError'))).toContain('busy');
  });
});
