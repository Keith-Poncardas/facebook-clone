import type { Metadata } from 'next';
import NextTopLoader from 'nextjs-toploader';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { buildRootMetadata } from '@/lib/seo';
import { buildThemeBootScript } from '@/lib/theme';
import './globals.css';

export function generateMetadata(): Metadata {
  return buildRootMetadata();
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          id="sb-theme-boot"
          dangerouslySetInnerHTML={{ __html: buildThemeBootScript() }}
        />
      </head>
      <body className="min-h-screen font-sans">
        <NextTopLoader
          color="var(--primary)"
          height={3}
          showSpinner={false}
          shadow="0 0 10px var(--primary),0 0 5px var(--primary)"
          showForHashAnchor={false}
        />
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
