import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';

const geistSans = localFont({
  src: './fonts/GeistVF.woff',
  variable: '--font-geist-sans',
});
const geistMono = localFont({
  src: './fonts/GeistMonoVF.woff',
  variable: '--font-geist-mono',
});

export const metadata: Metadata = {
  title: { default: 'MaHoura — Your little cinema', template: '%s | MaHoura' },
  applicationName: 'MaHoura',
  description: 'A private cinema for two. Watch, talk and share a movie night together.',
};

export const viewport: Viewport = { themeColor: '#161215', colorScheme: 'dark' };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} font-sans dark`}>
      <body>{children}</body>
    </html>
  );
}
