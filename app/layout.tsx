import type { Metadata } from "next";
import { headers } from "next/headers";
import { Wix_Madefor_Display, Wix_Madefor_Text } from "next/font/google";
import { PRODUCT } from "@/core/constants/brand";
import { THEME_INIT_SCRIPT } from "./components/theme-script";
import "./globals.css";

/*
 * Redesign 2026-11: Wix Madefor Display for page titles, card titles and
 * key numbers; Wix Madefor Text for body and UI (self-hosted by next/font,
 * variable weight, latin only).
 */
const display = Wix_Madefor_Display({
  subsets: ["latin"],
  weight: "variable",
  variable: "--font-wix-display",
  display: "swap",
});
const text = Wix_Madefor_Text({
  subsets: ["latin"],
  weight: "variable",
  variable: "--font-wix-text",
  display: "swap",
});

export const metadata: Metadata = {
  title: `${PRODUCT.name} — Dashboard`,
  description: PRODUCT.description,
};

/**
 * Root layout — reads the per-request CSP nonce minted in `proxy.ts`
 * (middleware) via the forwarded `x-nonce` request header and makes it
 * available for server components that render `<Script nonce=…>`.
 *
 * Next 16's server runtime automatically propagates the nonce to its
 * own bootstrap / RSC flight payload inline scripts once `headers()`
 * has been consumed in a layout — this is the documented activation
 * pattern. Without this read, the CSP `'strict-dynamic' 'nonce-…'`
 * directive in production blocks Next's inline bootstrap scripts and
 * the dashboard fails to hydrate.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Consume x-nonce so Next 16 treats this route as nonce-aware. Next
  // applies it to its own inline scripts once the layout has read it; the
  // before-paint theme script carries it too.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={`${display.variable} ${text.variable}`} suppressHydrationWarning>
      <head>
        {/* Appearance (Light / Dark / System): set before the first paint. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="bg-bg-app text-text antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
