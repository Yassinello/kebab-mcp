/**
 * The owner's Appearance choice (Light / Dark / System), stored per browser.
 * Shared by the root layout (server: the before-paint script) and the
 * Appearance control (client, app/components/theme.tsx).
 */
export const THEME_STORAGE_KEY = "doggybrain-theme";

/**
 * Runs inline in <head>, before the first paint (with the request's CSP
 * nonce): a forced theme never flashes the other one. Tiny, never throws.
 */
export const THEME_INIT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY
)});if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;
