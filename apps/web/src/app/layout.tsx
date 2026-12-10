import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { BRAND } from "@/lib/brand";
import { DemoBanner } from "@/components/demo-banner";

export const metadata: Metadata = {
  title: BRAND.name,
  description: BRAND.tagline,
};

// minimumScale 1 stops phones zooming out past the screen width. Zooming in stays fully available.
// Without it, one element wider than the screen lets the page shrink and the layout falls apart (#336).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  minimumScale: 1,
};

// Apply the saved preference before the browser paints the body.
const themeScript = `try {
  const saved = localStorage.getItem("pennyats:theme");
  const dark = saved === "dark" || (saved !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Dynamic rendering supplies a new CSP nonce to this script and Next.js hydration.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Browsers strip nonce from the DOM after applying CSP; suppress the known hydration warning. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-screen antialiased">
        <DemoBanner />
        {children}
      </body>
    </html>
  );
}
