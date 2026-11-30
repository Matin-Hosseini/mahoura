import { LuMaximize, LuMessageCircle, LuMinimize, LuPanelRightClose } from 'react-icons/lu';
import styles from './party.module.css';

type Props = {
  chatVisible: boolean;
  theater: boolean;
  onChat: () => void;
  onTheater: () => void;
};

export function RoomViewControls({ chatVisible, theater, onChat, onTheater }: Props) {
  return (
    <div className={styles.viewControls} role="group" aria-label="Room view">
      <button
        type="button"
        className={styles.secondary}
        aria-controls="room-chat"
        aria-expanded={chatVisible}
        onClick={onChat}
      >
        {chatVisible ? (
          <LuPanelRightClose aria-hidden="true" />
        ) : (
          <LuMessageCircle aria-hidden="true" />
        )}
        {chatVisible ? 'Hide chat' : 'Show chat'}
      </button>
      <button type="button" className={styles.secondary} aria-pressed={theater} onClick={onTheater}>
        {theater ? <LuMinimize aria-hidden="true" /> : <LuMaximize aria-hidden="true" />}
        Cinema focus
      </button>
    </div>
  );
}
