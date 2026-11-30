/** One screenshot of Doggybrain in the guide. */
export interface Shot {
  src: string;
  alt: string;
  width: number;
  height: number;
  /** Numbered pins on the picture (`x`, `y` in % of its size) and what they point at. */
  notes?: { x: number; y: number; text: string }[];
}

/**
 * Captured from a local v0.1.29 instance with demo data (Playwright,
 * light theme, 1440 px wide at 2x, resized to WebP: 1600 px for the
 * dashboard, 1200 px for the smaller screens). The address shown is a
 * placeholder (`alex-doggybrain.vercel.app`) and the admin key is masked.
 * Pin positions match these pictures: re-check them when they change.
 */
export const SHOTS = {
  welcomeKey: {
    src: "/how-it-works/welcome-key.webp",
    alt: "The first-run page, step Admin key: “Save your admin key”, the key in an orange box with a Copy button, the ticked box “I saved my admin key” and the button Continue → Connect.",
    width: 1200,
    height: 1057,
  },
  welcomeConnect: {
    src: "/how-it-works/welcome-connect.webp",
    alt: "The last first-run step, “Your Doggybrain is ready”: I already have a Doggybrain, with an Import my brain button for a .dbrain file; Name your assistant with Name Captain and Role chief of staff, saved; then Connect Claude with its orange button, the server address ending in /api/mcp with a Copy button, three steps (Add the connector, Authorise, Choose its profile), the phrase “Set up my Doggybrain” to say in Claude, and Check the server.",
    width: 1200,
    height: 1722,
  },
  welcomeOtherClients: {
    src: "/how-it-works/welcome-other-clients.webp",
    alt: "The “Other AI clients” panel of the first-run page: an Add to Cursor button, the Claude Code command claude mcp add --transport http doggybrain followed by the address, the ChatGPT steps (Settings → Apps & Connectors → Developer mode) and a note that other clients need their own key from AI clients → Connect.",
    width: 1200,
    height: 560,
  },
  consent: {
    src: "/how-it-works/consent.webp",
    alt: "The sign-in page an AI client opens on your Doggybrain: “Connect Claude? You will then be sent back to claude.ai.” Claude will connect with the profile Captain, chosen in a menu, Acts directly; Allow and Deny buttons.",
    width: 1200,
    height: 920,
  },
  overview: {
    src: "/how-it-works/overview.webp",
    alt: "The Overview page: a card “3 things wait for your OK” (1 action to approve, 2 proposed changes) with Open Inbox; Your assistants with the Telegram bot, active, its day and its daily budget; and Your Doggybrain: About you filled, 4 facts, 5 skills, 8 notes, 7 AI clients connected.",
    width: 1600,
    height: 1111,
    notes: [
      { x: 11, y: 13.9, text: "The Inbox counter: what waits for your OK." },
      { x: 58, y: 16.6, text: "Approvals and proposals, one click from the Inbox." },
      { x: 23.4, y: 40.8, text: "An assistant that works without you, with today’s budget." },
      {
        x: 24.9,
        y: 81.2,
        text: "Your brain at a glance: About you, facts, skills, notes, clients.",
      },
    ],
  },
  inbox: {
    src: "/how-it-works/inbox.webp",
    alt: "The Inbox: filters All, Needs your OK, Profile, Facts, Skills; a Needs approval card where ChatGPT, on the Research profile, asks to write the note Projects/Benchmark/Pricing benchmark draft.md, with its exact arguments and Approve and Refuse buttons; below, a proposal from the Telegram bot to add a line to About you, shown as a diff, with Accept, Edit then accept and Refuse.",
    width: 1600,
    height: 1111,
    notes: [
      { x: 49.5, y: 14.6, text: "Filters: actions to approve, and proposed changes." },
      {
        x: 52.5,
        y: 21.5,
        text: "ChatGPT asked to write a note. Its profile says Needs approval: nothing ran.",
      },
      {
        x: 49.6,
        y: 40.3,
        text: "Approve runs exactly these arguments, once. Refuse, and nothing happens.",
      },
      {
        x: 23.4,
        y: 46.1,
        text: "A proposal from an assistant: one more line for About you, as a diff.",
      },
    ],
  },
  activity: {
    src: "/how-it-works/activity.webp",
    alt: "The Activity page: “3 things wait for your decision”, a Client filter and an Errors only box, then today’s calls in plain words, newest first: ChatGPT asked your approval to use vault_write (Waiting for you), Hermes searched your notes (Done), Codex listed your skills, Telegram bot proposed a profile change (Proposed), and more.",
    width: 1600,
    height: 1111,
  },
  aboutYou: {
    src: "/how-it-works/about-you.webp",
    alt: "The About you page: a Markdown text (Alex Martin, founder of Northwind; Right now: raising a Series A, hiring a Head of Sales; Preferences), a Write it here / Use a note switch, a Save button, the History, and a link to Settings → Your data for moving to another Doggybrain.",
    width: 1600,
    height: 1000,
  },
  yourData: {
    src: "/how-it-works/your-data.webp",
    alt: "Settings → Your data: Take your brain to go, with In your file counting About you and instructions, skills, memory facts, notes, profiles, custom tools, API connections, connector and instance settings, AI clients to reconnect, and secrets not included; an Include secrets box; What is and isn't in the file; the Download my brain (.dbrain) button; below, Bring your brain with a file picker for your .dbrain file.",
    width: 1600,
    height: 1111,
  },
  skills: {
    src: "/how-it-works/skills.webp",
    alt: "The Skills page: five skills tagged rituals (Morning brief, Weekly review, Remember, Meeting prep, Read later), each with its description, when it was last used, its version and an Actions menu; an Add a skill button; Download all skills (.zip); and the panels Use your skills in every AI client and How to use skills.",
    width: 1600,
    height: 1000,
  },
  memoryNotes: {
    src: "/how-it-works/memory-notes.webp",
    alt: "Memory → Notes: a search box, Facts on three subjects (Ana Silva, Atlas, Sarah Klein), the folders of notes (one marked assistant), and the note Head of Sales shortlist open, labelled Saved by an AI client.",
    width: 1600,
    height: 1000,
  },
  memorySearch: {
    src: "/how-it-works/memory-search.webp",
    alt: "Memory → Search: How your notes are searched, Keywords; the keywords index (8 notes, 8 passages, last sync, Ready, Reindex) and the meaning index, off; then Search by meaning with a choice of provider (Upstash, recommended, or Cloudflare Workers AI), the connection fields and a notice: what leaves this instance, who receives the text, when, and what they keep.",
    width: 1600,
    height: 1111,
  },
  memoryStorage: {
    src: "/how-it-works/memory-storage.webp",
    alt: "Memory → Storage: where your notes are stored (Doggybrain database, in use), with GitHub repository and Google Drive each to set up, then Move your notes and Open your notes in Obsidian.",
    width: 1600,
    height: 1111,
  },
  connectors: {
    src: "/how-it-works/connectors.webp",
    alt: "The Connectors page: tabs All, Active, Needs setup; rows for Google Workspace, Slack, Notion, Memory Vault, LinkedIn and WhatsApp through Unipile, GitHub Issues, each with a status, what it does, what an Asks first assistant may do with it, and an on/off switch.",
    width: 1600,
    height: 1000,
  },
  profiles: {
    src: "/how-it-works/profiles.webp",
    alt: "The Profiles page: the four leash lengths as a legend and a New profile button; Captain (default, chief of staff, Acts directly) used by the main key, Codex, Claude and Cursor; Research (Notes only, asks before one tool) used by ChatGPT; Night watch (Read only) used by Hermes; Telegram bot (Asks first).",
    width: 1600,
    height: 1000,
  },
  profilePermissions: {
    src: "/how-it-works/profile-permissions.webp",
    alt: "The Research profile, tab Permissions: tabs Instructions, Permissions, Accounts & data, Clients; “Custom: 1 tool changed from Notes only” with Reset to Notes only; the four modes as cards (Acts directly, Asks first, Notes only selected, Read only); then the Tools list, starting with Your brain.",
    width: 1600,
    height: 1111,
    notes: [
      { x: 56, y: 28.1, text: "What this profile reads, may do, may reach, and who uses it." },
      { x: 45, y: 42.9, text: "One tool changed from its mode: the profile is Custom." },
      { x: 50.4, y: 58.9, text: "The mode: the starting point for every tool." },
    ],
  },
  profileTools: {
    src: "/how-it-works/profile-tools.webp",
    alt: "Further down the same profile: tool rows such as Forget a fact (Blocked), Propose a skill (Always allow), Write a note (Needs approval), Append to a note (Always allow); then one card per app (Memory Vault, About you, Facts, Doggybrain views, Skills, Admin & Observability) with an on/off switch, and Not set up (12).",
    width: 1600,
    height: 1111,
    notes: [
      { x: 58, y: 23.2, text: "One rule per tool: Always allow, Needs approval or Blocked." },
      { x: 72, y: 53.3, text: "Turn an app off for this profile: its tools disappear." },
    ],
  },
  aiClients: {
    src: "/how-it-works/ai-clients.webp",
    alt: "The AI clients page: the Main key, used by Claude, on the Captain profile, with Change profile and a warning that it also opens the dashboard (Give it its own connection); then dedicated keys for ChatGPT (Research), Codex (Captain), Hermes (Night watch) and the Telegram bot (an assistant key), each with its last call and its profile.",
    width: 1600,
    height: 1111,
  },
  connectClient: {
    src: "/how-it-works/connect-client.webp",
    alt: "The Connect a client dialog: Claude or ChatGPT (signs in with your Doggybrain URL), A tool that needs a key (Claude Code, Cursor, scripts), An assistant that works without you (chief of staff).",
    width: 1600,
    height: 1000,
  },
  connectKey: {
    src: "/how-it-works/connect-key.webp",
    alt: "Connect a client, A tool that needs a key: name it after the tool (Claude Code), pick its profile (Captain selected, Research, Night watch, Telegram bot, or New profile), then Create the key.",
    width: 1600,
    height: 1000,
  },
  settings: {
    src: "/how-it-works/settings.webp",
    alt: "The Settings page: sections General, Storage, Your data, Health and Documentation, a Developer mode switch; General holds your name, time zone and language, a line pointing to Your data for backups and moving to another instance, Save settings, Connect a client by hand, and Backup, updates and diagnostics.",
    width: 1600,
    height: 1111,
  },
} as const satisfies Record<string, Shot>;
