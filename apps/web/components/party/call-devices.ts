export type CallDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';
export type DeviceOption = { id: string; label: string };
export const defaultDevice = 'default';

export type DeviceView = {
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';
  options: Record<CallDeviceKind, DeviceOption[]>;
  selected: Record<CallDeviceKind, string>;
  outputSupported: boolean;
  pending: CallDeviceKind | null;
  error: string;
};

const defaultOption = { id: defaultDevice, label: 'System default' };
const labels: Record<CallDeviceKind, string> = {
  audioinput: 'Microphone',
  videoinput: 'Camera',
  audiooutput: 'Speaker',
};

export const emptyDevices: DeviceView = {
  status: 'idle',
  options: {
    audioinput: [defaultOption],
    videoinput: [defaultOption],
    audiooutput: [defaultOption],
  },
  selected: { audioinput: defaultDevice, videoinput: defaultDevice, audiooutput: defaultDevice },
  outputSupported: false,
  pending: null,
  error: '',
};

export function listDeviceOptions(devices: Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label'>[]) {
  const options = {
    audioinput: [defaultOption],
    videoinput: [defaultOption],
    audiooutput: [defaultOption],
  };
  for (const { kind, deviceId, label } of devices) {
    const list = options[kind];
    if (!deviceId || list.some((item) => item.id === deviceId)) continue;
    list.push({ id: deviceId, label: label.trim() || `${labels[kind]} ${list.length}` });
  }
  return options;
}

export function supportsOutputSelection() {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

export function deviceFailure(error: unknown) {
  if (
    error instanceof Error ||
    (typeof DOMException !== 'undefined' && error instanceof DOMException)
  ) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Media permission was denied. Allow access in your browser and try again.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'The selected device is unavailable. Refresh devices and choose another one.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'The device is busy or could not be opened. Check other apps and try again.';
      default:
        return error.message || 'The selected media device could not be enabled.';
    }
  }
  return 'The selected media device could not be enabled.';
}
