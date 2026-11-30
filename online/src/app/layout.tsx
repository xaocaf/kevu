import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '../styles/app.css';

export const metadata: Metadata = {
  title: 'kevu',
  description: 'A password manager that keeps your vault encrypted in your own browser.',
  icons: { icon: '/kevu-mark.svg' },
  referrer: 'no-referrer',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="ink" suppressHydrationWarning>
      <head>
        <script src="/theme-init.js" />
      </head>
      <body>
        {children}
        <noscript>
          <p className="boot-note">kevu needs JavaScript to encrypt and decrypt your vault in the browser.</p>
        </noscript>
      </body>
    </html>
  );
}
