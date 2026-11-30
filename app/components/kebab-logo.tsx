/**
 * Compatibility alias: the landing page (app/landing, rebuilt separately)
 * still imports `KebabLogo`. New code imports `DoggybrainLogo` from
 * ./doggybrain-logo. Remove this file once nothing imports it.
 */
export { DoggybrainLogo as KebabLogo } from "./doggybrain-logo";
