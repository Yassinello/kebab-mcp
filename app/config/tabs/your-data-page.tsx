"use client";

import { BringYourBrain, TakeYourBrain } from "./brain-move";
import { YourDataSection } from "./your-data";

/**
 * Settings → Your data: "Take your brain to go" (one .dbrain file with
 * everything), "Bring your brain" (import one: from another instance, or
 * after a new setup), and a readable copy (Markdown zip).
 */
export function YourDataPage({ highlightImport = false }: { highlightImport?: boolean }) {
  return (
    <div className="max-w-3xl space-y-10">
      <TakeYourBrain />
      <div className="border-t border-border pt-8">
        <BringYourBrain highlight={highlightImport} />
      </div>
      <div className="border-t border-border pt-8">
        <YourDataSection />
      </div>
    </div>
  );
}
