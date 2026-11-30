/**
 * Profiles v3 (PRF-13) — the name and role typed in the setup wizard's
 * "Name your assistant" (app/welcome/steps/test.tsx). The wizard has no
 * dashboard session yet, so it leaves them here; the first Overview saves
 * them on the `default` profile (app/config/tabs/overview/profiles-upgrade.tsx).
 */
export const PENDING_ASSISTANT_KEY = "kebab.welcome.assistantName";

export interface PendingAssistant {
  name: string;
  role: string;
}
