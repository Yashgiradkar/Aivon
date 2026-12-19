const isDev = process.env.NODE_ENV !== "production";

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@workspace/ui"],
  devIndicators: false,
  compress: true,
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "@workspace/ui",
      "date-fns",
      "jotai",
      "@convex-dev/agent",
    ],
  },
  async headers() {
    const dailyScriptDomains =
      "https://c.daily.co https://*.daily.co https://*.dailywebrtc.com https://*.dailywebrtc.net";
    const dailyConnectDomains =
      "https://c.daily.co https://*.daily.co wss://*.daily.co https://*.dailywebrtc.com wss://*.dailywebrtc.com https://*.dailywebrtc.net wss://*.dailywebrtc.net";
    const csp = isDev
      ? `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: ${dailyScriptDomains}; worker-src 'self' blob: ${dailyScriptDomains}; frame-src 'self' blob: ${dailyScriptDomains}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://*.convex.cloud wss://*.convex.cloud https://*.convex.site https://api.vapi.ai https://*.vapi.ai wss://*.vapi.ai ${dailyConnectDomains} ws: http:; media-src 'self' blob: mediastream: https:; frame-ancestors http: https: 'self'; object-src 'none'; base-uri 'self'`
      : `default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${dailyScriptDomains}; worker-src 'self' blob: ${dailyScriptDomains}; frame-src 'self' blob: ${dailyScriptDomains}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://*.convex.cloud wss://*.convex.cloud https://*.convex.site https://api.vapi.ai https://*.vapi.ai wss://*.vapi.ai ${dailyConnectDomains}; media-src 'self' blob: mediastream: https:; frame-ancestors https:; object-src 'none'; base-uri 'self'`;

    return [
      // Security headers applied only to app routes — NOT to /_next/static assets.
      // X-Content-Type-Options: nosniff on /_next/static/css/* causes browsers to
      // reject CSS served without an explicit Content-Type header (dev server issue).
      {
        source: "/((?!_next/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=*, geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          // Widget is embedded in iframes on external pages — allow cross-origin reads
          // but restrict opener access to prevent tab-napping
          { key: "Cross-Origin-Opener-Policy", value: "unsafe-none" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
          {
            key: "Content-Security-Policy",
            value: csp,
          },
        ],
      },
      // Long-lived immutable cache only for hashed production assets.
      // Dev chunk filenames (e.g. webpack.js, layout.js) are unhashed; caching them
      // as immutable causes stale chunk mismatches and webpack runtime crashes.
      ...(isDev
        ? [
            {
              source: "/_next/static/:path*",
              headers: [
                {
                  key: "Cache-Control",
                  value: "no-store, must-revalidate",
                },
              ],
            },
          ]
        : [
            {
              source: "/_next/static/:path*",
              headers: [
                {
                  key: "Cache-Control",
                  value: "public, max-age=31536000, immutable",
                },
              ],
            },
          ]),
    ];
  },
};

export default nextConfig;
