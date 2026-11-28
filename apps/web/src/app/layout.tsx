import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { BRAND } from "@/lib/brand";
import { DemoBanner } from "@/components/demo-banner";

export const metadata: Metadata = {
  title: BRAND.name,
  description: BRAND.tagline,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Nonces are per request, so HTML cannot be statically rendered and reused.
  await headers();
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <DemoBanner />
        {children}
      </body>
    </html>
  );
}
