import { ClerkProvider } from '@clerk/nextjs'
import { Geist, Geist_Mono } from "next/font/google"
import type { Metadata, Viewport } from "next";

import "@workspace/ui/globals.css"
import { Providers } from "@/components/providers"
import { Toaster } from "@workspace/ui/components/sonner";

export const metadata: Metadata = {
  title: "Aivon — AI Customer Support Dashboard",
  description: "Manage conversations, AI responses, and customer support queues.",
  icons: {
    icon: "/logo.svg",
    shortcut: "/logo.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#3C82F6",
};

const fontSans = Geist({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
})

const fontMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
})

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const clerkUrl = process.env.NEXT_PUBLIC_CLERK_FRONTEND_API_URL;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Preconnect to Convex & Clerk to reduce auth and WebSocket handshake latency */}
        {convexUrl && (
          <>
            <link rel="preconnect" href={convexUrl} crossOrigin="anonymous" />
            <link rel="dns-prefetch" href={convexUrl} />
          </>
        )}
        {clerkUrl && (
          <>
            <link rel="preconnect" href={clerkUrl} crossOrigin="anonymous" />
            <link rel="dns-prefetch" href={clerkUrl} />
          </>
        )}
      </head>
      <body
        className={`${fontSans.variable} ${fontMono.variable} font-sans antialiased `}
      >
        <ClerkProvider
          signInUrl="/sign-in"
          signUpUrl="/sign-up"
          afterSignOutUrl="/sign-in"
          appearance={{
            variables: {
              colorPrimary: "#3C82F6"
            }
          }}
        >
          <Providers>
            <Toaster />
            {children}
          </Providers>
        </ClerkProvider>
      </body>
    </html>
  )
}
