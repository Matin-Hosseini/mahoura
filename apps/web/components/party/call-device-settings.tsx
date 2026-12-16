'use client';

import { LuRefreshCw, LuSettings } from 'react-icons/lu';
import { type CallDeviceKind, type DeviceView } from './call-devices';
import styles from './call-panel.module.css';

type Props = {
  devices: DeviceView;
  disabled: boolean;
  onSelect: (kind: CallDeviceKind, id: string) => void;
  onRefresh: () => void;
};

const fields: { kind: CallDeviceKind; label: string }[] = [
  { kind: 'audioinput', label: 'Microphone' },
  { kind: 'videoinput', label: 'Camera' },
  { kind: 'audiooutput', label: 'Lounge audio output' },
];

export function CallDeviceSettings({ devices, disabled, onSelect, onRefresh }: Props) {
  const loading = devices.status === 'loading';
  const unavailable = devices.status === 'unavailable';
  const busy = disabled || !!devices.pending;
  return (
    <details className={styles.deviceSettings}>
      <summary>
        <LuSettings aria-hidden="true" /> Audio and video devices
      </summary>
      <div className={styles.deviceBody}>
        <p>Device settings affect only your call. The movie audio is unchanged.</p>
        {fields.map(({ kind, label }) => {
          const options = devices.options[kind];
          const selected = devices.selected[kind];
          const missing = !options.some((option) => option.id === selected);
          const supported = kind !== 'audiooutput' || devices.outputSupported;
          return (
            <label key={kind} className={styles.deviceField}>
              <span>{label}</span>
              <select
                value={selected}
                disabled={busy || unavailable || loading || !supported}
                onChange={(event) => onSelect(kind, event.target.value)}
              >
                {missing && (
                  <option value={selected} disabled>
                    Selected device unavailable
                  </option>
                )}
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
        {!devices.outputSupported && (
          <p>Speaker selection is unavailable here. Use your system sound settings.</p>
        )}
        {unavailable && <p>Device listing requires a supported browser on HTTPS or localhost.</p>}
        {devices.status === 'error' && (
          <p>Could not list devices. Select Refresh devices to retry.</p>
        )}
        {devices.status === 'ready' && (
          <p>Some devices and names may appear only after you turn on the microphone or camera.</p>
        )}
        <button
          type="button"
          className={styles.audioHint}
          disabled={busy || loading || unavailable}
          onClick={onRefresh}
        >
          <LuRefreshCw aria-hidden="true" /> Refresh devices
        </button>
        {(loading || devices.pending) && (
          <p role="status">{devices.pending ? 'Switching device…' : 'Refreshing devices…'}</p>
        )}
        {devices.error && (
          <p role="alert" className={styles.error}>
            {devices.error}
          </p>
        )}
      </div>
    </details>
  );
}
