import { headers } from "next/headers";
import { Wix_Madefor_Display } from "next/font/google";
import { Walk } from "./walk";

const wix = Wix_Madefor_Display({
  subsets: ["latin"],
  weight: "variable",
  variable: "--font-wix",
  display: "swap",
});

/**
 * The public homepage of the showcase (`INSTANCE_MODE=showcase`): "The Walk".
 * Reads the request's CSP nonce so the tiny before-paint script that picks
 * the layout (live street or vertical fallback) is allowed to run.
 */
export default async function LandingPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <Walk className={wix.variable} nonce={nonce} />;
}
