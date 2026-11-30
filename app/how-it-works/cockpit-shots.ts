/** One annotated screenshot of the dashboard ("the cockpit"). */
export interface CockpitShot {
  id: string;
  title: string;
  caption: string;
  src: string;
  alt: string;
  width: number;
  height: number;
  /** Numbered pins on the picture (`x`, `y` in % of its size) and what they point at. */
  notes: { x: number; y: number; text: string }[];
}

/**
 * Captured from a local instance with demo data (Playwright, light theme,
 * 1280 × 800 at 2x, resized to 1600 px WebP). Pin positions match these
 * pictures: re-check them when the pictures are refreshed.
 */
export const COCKPIT_SHOTS: CockpitShot[] = [
  {
    id: "overview",
    title: "Overview",
    caption: "Your brain at a glance, and what your assistants are up to.",
    src: "/how-it-works/overview.webp",
    alt: "The Doggybrain Overview page: an assistant card for Captain on Telegram, active, with one task done today, two proposals waiting and its daily budget; below, Your Doggybrain with About you filled, 3 facts, 4 skills, 8 notes and 6 connected AI clients.",
    width: 1600,
    height: 1000,
    notes: [
      { x: 18.5, y: 17.5, text: "The Inbox counter: what waits for you." },
      { x: 21.4, y: 34.6, text: "An assistant that works without you, with today's budget." },
      { x: 59.8, y: 46.7, text: "What it is waiting for, one click from the Inbox." },
      { x: 23.5, y: 82, text: "About you, facts, skills, notes and connected AI clients." },
    ],
  },
  {
    id: "inbox",
    title: "Inbox",
    caption: "Where the leash is held: requests that need your OK, and proposed changes.",
    src: "/how-it-works/inbox.webp",
    alt: "The Doggybrain Inbox: a Needs approval card where ChatGPT, on the Research profile, asks to write a note, with its exact arguments and Approve and Reject buttons; below, a proposal from Captain on Telegram to add a line to About you, shown as a diff.",
    width: 1600,
    height: 1000,
    notes: [
      {
        x: 23,
        y: 44.8,
        text: "ChatGPT asked to write a note. Its profile says Needs approval, so nothing ran.",
      },
      { x: 94, y: 55.5, text: "The exact arguments. Approve, and only these run, once." },
      { x: 23.5, y: 64.5, text: "Approve or reject. Unanswered requests expire." },
      {
        x: 23.5,
        y: 74.9,
        text: "A proposal from an assistant: an addition to About you, as a diff.",
      },
    ],
  },
  {
    id: "profiles",
    title: "Profiles",
    caption: "One brief per kind of AI client: its mode, its permissions, the clients using it.",
    src: "/how-it-works/profiles.webp",
    alt: "The Doggybrain Profiles page listing four profiles: Captain (default, chief of staff, Acts directly) used by the main key and Codex; Research (Notes only, asks before one tool) used by ChatGPT; Night watch (Read only) used by Hermes; and Captain on Telegram (based on Asks first).",
    width: 1600,
    height: 1000,
    notes: [
      { x: 23.2, y: 37, text: "The default profile, named at set-up: Captain, chief of staff." },
      { x: 84, y: 37, text: "Its mode: Acts directly, Asks first, Notes only or Read only." },
      { x: 23.2, y: 59.5, text: "Custom: one tool switched to Needs approval." },
      { x: 31, y: 79.4, text: "The AI clients on each profile." },
    ],
  },
  {
    id: "memory",
    title: "Memory",
    caption: "The notes and facts your AI clients saved, readable and editable by you.",
    src: "/how-it-works/memory.webp",
    alt: "The Doggybrain Memory page: facts about three subjects (Ana Silva, Atlas, Sarah Klein), notes grouped by folder (Agents, Meetings, Memory, Projects, Read later) and the note Head of Sales shortlist open, labelled as saved by an AI client.",
    width: 1600,
    height: 1000,
    notes: [
      { x: 34, y: 25.7, text: "Search: by keywords always, by meaning if you turn it on." },
      { x: 23.1, y: 39.4, text: "Facts: one dated line per subject, found from any client." },
      { x: 23.1, y: 51, text: "Notes by folder; an assistant's own folder is marked." },
      { x: 77.2, y: 58.5, text: "Who wrote it: notes saved by an AI client are labelled." },
    ],
  },
];
