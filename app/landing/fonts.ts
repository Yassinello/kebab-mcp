import { Homemade_Apple, Wix_Madefor_Display } from "next/font/google";

/**
 * The public site's fonts, loaded once and shared by every public page
 * (next/font "font definitions file"): Wix Madefor Display for everything,
 * and a handwritten face for the manifesto's signature only.
 */
export const wix = Wix_Madefor_Display({
  subsets: ["latin"],
  weight: "variable",
  variable: "--font-wix",
  display: "swap",
});

export const signatureFont = Homemade_Apple({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-signature",
  display: "swap",
  preload: false,
});
