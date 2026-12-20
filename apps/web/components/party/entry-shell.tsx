import type { ReactNode } from 'react';
import { LuHeart, LuLockKeyhole } from 'react-icons/lu';
import { BrandMark } from '../brand/brand-mark';
import { ShineBorder } from '../ui/shine-border';
import { ShimmerButton } from '../ui/shimmer-button';
import styles from './entry.module.css';

export function EntryShell({ children }: { children: ReactNode }) {
  return (
    <main className={styles.entry}>
      <header className={styles.header}>
        <BrandMark />
        <span className={styles.privateLabel}>
          <LuLockKeyhole aria-hidden="true" /> Private by invitation
        </span>
      </header>
      <div className={styles.content}>{children}</div>
      <footer className={styles.footer}>
        <span>
          <LuHeart aria-hidden="true" /> Made for two.
        </span>
        <span>Different places. Shared moments.</span>
      </footer>
    </main>
  );
}

export function EntryCard({ children }: { children: ReactNode }) {
  return (
    <div className={styles.card}>
      <ShineBorder
        shineColor={['#E11D48', '#FFB3B6', '#FFB95F']}
        duration={18}
        aria-hidden="true"
      />
      {children}
    </div>
  );
}

export function EntrySubmit({ children, disabled }: { children: ReactNode; disabled: boolean }) {
  return (
    <ShimmerButton
      type="submit"
      className={styles.submit}
      background="var(--brand-accent-strong)"
      shimmerColor="#FFB3B6"
      shimmerDuration="8s"
      borderRadius="12px"
      disabled={disabled}
    >
      {children}
    </ShimmerButton>
  );
}
