'use client';

import type { ComponentType } from 'react';
import { LuClapperboard, LuCopy, LuListVideo, LuMessagesSquare } from 'react-icons/lu';
import { RippleButton } from '../ui/ripple-button';
import styles from './party.module.css';

type Item = {
  label: string;
  icon: ComponentType<{ 'aria-hidden'?: boolean }>;
  onClick: () => void;
};

export function BottomToolbar({ items }: { items: Item[] }) {
  return (
    <nav className={styles.bottomToolbar} aria-label="Quick room actions">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <RippleButton
            key={item.label}
            type="button"
            rippleColor="rgba(255,255,255,0.35)"
            className={styles.bottomAction}
            onClick={item.onClick}
          >
            <Icon aria-hidden={true} />
            <span>{item.label}</span>
          </RippleButton>
        );
      })}
    </nav>
  );
}

export const bottomToolbarIcons = {
  cinema: LuClapperboard,
  playlist: LuListVideo,
  chat: LuMessagesSquare,
  invite: LuCopy,
};
