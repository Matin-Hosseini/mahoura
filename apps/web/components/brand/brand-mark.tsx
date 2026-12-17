import Image from 'next/image';
import Link from 'next/link';
import styles from './brand.module.css';

export function BrandMark() {
  return (
    <Link href="/" className={styles.mark} aria-label="MaHoura home">
      <Image src="/brand/symbol.png" width={44} height={44} alt="" unoptimized />
      <span>
        MaHoura<span className={styles.dot}>.</span>
      </span>
    </Link>
  );
}

export function BrandArtwork() {
  return (
    <Image
      src="/brand/logo.webp"
      alt=""
      width={640}
      height={640}
      className={styles.artwork}
      unoptimized
    />
  );
}
