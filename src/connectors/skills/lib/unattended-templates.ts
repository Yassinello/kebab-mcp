/**
 * COS-04: the rituals of an unattended assistant (run by its own scheduler,
 * not by the user). Listed in the dashboard catalogue and by
 * skill_templates_list; not offered as starter skills on the welcome page
 * nor suggested by the guided setup, which are about the brain alone.
 */
const UNATTENDED_TEMPLATES: ReadonlySet<string> = new Set([
  "chief-of-staff-brief",
  "chief-of-staff-review",
]);

export function isUnattendedTemplate(name: string): boolean {
  return UNATTENDED_TEMPLATES.has(name);
}
