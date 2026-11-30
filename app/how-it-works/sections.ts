/**
 * The sections of /how-it-works, in order and in four groups: the sidebar,
 * the mobile "On this page" menu and the page share this list. Ids are the
 * public anchors (`/how-it-works#set-up` is the site's "Adopt him" link):
 * rename one only with a redirect in mind.
 */
export const GROUPS = [
  {
    id: "understand",
    label: "Understand",
    sections: [
      { id: "in-one-minute", label: "In one minute" },
      { id: "architecture", label: "Architecture" },
      { id: "a-requests-journey", label: "A request’s journey" },
      { id: "what-leaves-your-account", label: "What leaves your account" },
    ],
  },
  {
    id: "set-up-guide",
    label: "Set up",
    sections: [
      { id: "set-up", label: "Before you start" },
      { id: "deploy", label: "Deploy on Vercel" },
      { id: "claim-your-instance", label: "Claim your instance" },
      { id: "connect-claude", label: "Connect Claude" },
      { id: "connect-chatgpt", label: "Connect ChatGPT" },
      { id: "connect-other-clients", label: "Claude Code, Cursor, Codex" },
      { id: "first-prompt", label: "Your first prompt" },
      { id: "updating", label: "Updating your instance" },
      { id: "troubleshooting", label: "Troubleshooting" },
    ],
  },
  {
    id: "use-it",
    label: "Use it",
    sections: [
      { id: "overview", label: "Overview" },
      { id: "inbox", label: "Inbox and approvals" },
      { id: "about-you", label: "About you" },
      { id: "skills", label: "Skills" },
      { id: "memory", label: "Memory" },
      { id: "connectors", label: "Connectors" },
      { id: "profiles", label: "Profiles and the leash" },
      { id: "ai-clients", label: "AI clients" },
      { id: "activity", label: "Activity" },
      { id: "settings", label: "Settings and appearance" },
      { id: "move-your-brain", label: "Take your brain elsewhere" },
    ],
  },
  {
    id: "trust",
    label: "Trust",
    sections: [
      { id: "privacy-and-security", label: "Privacy and security" },
      { id: "faq", label: "FAQ" },
      { id: "glossary", label: "Glossary" },
    ],
  },
] as const;

export type SectionId = (typeof GROUPS)[number]["sections"][number]["id"];

/** Every section, flat, in page order. */
export const SECTIONS: readonly { id: SectionId; label: string; group: string }[] = GROUPS.flatMap(
  (g) => g.sections.map((s) => ({ id: s.id, label: s.label, group: g.label }))
);
