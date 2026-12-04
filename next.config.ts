import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next 16.3 rewrites AGENTS.md on every start; the project keeps its own.
  agentRules: false,
  // Supabase project this deployment talks to. Both values are public (they
  // ship to the browser anyway) and are inlined at build time, so they win
  // over any stale NEXT_PUBLIC_* build variable left in the Cloudflare
  // dashboard. SUPABASE_SERVICE_ROLE_KEY stays a Cloudflare secret and must
  // come from this same project.
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://tzuxqxmywylhobhxrwug.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR6dXhxeG15d3lsaG9iaHhyd3VnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUwNjY5NDksImV4cCI6MjExMDY0Mjk0OX0.ogl-Z4BFNJeINfLX1rxVvnlPN4jJt27rDuTY1Akw5a0",
  },
  turbopack: {
    root: __dirname,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // The CRM has no legitimate reason to be framed -- blocks
          // clickjacking overlays on the payment/booking screens.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Don't leak internal URLs (client ids, contract ids) to
          // external sites via the Referer header.
          { key: "Referrer-Policy", value: "same-origin" },
          // The passport scanner uses the camera on the person's own request.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
          // HTTPS only, for two years -- a first visit over plain http can no
          // longer be downgraded or intercepted on the way to the login form.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // Directives that cannot break a page (unlike a script/connect
          // allow-list): nobody may frame the app, inject a <base>, post a form
          // to another site, or embed a plug-in object.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
          // A window opened from another site cannot reach back into this one.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      {
        // A client's cabinet: the link itself is the key, so it must not be
        // indexed, stored by a proxy or browser cache, or sent on as a
        // Referer anywhere.
        source: "/c/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
