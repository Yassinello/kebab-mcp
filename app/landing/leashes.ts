/**
 * The four leash lengths of the Control section, one per product mode
 * (the access level an AI client gets). Longest leash first.
 *
 * `slack` is how much rope hangs between your hand and César (1 = taut),
 * `lead` how far across the screen he walks (share of the viewport width;
 * the hand holding the leash is top right, so a smaller number means
 * further away).
 */
export const LEASHES = [
  {
    value: "lead",
    name: "Lead dog",
    mode: "Acts directly",
    line: "Uses every tool you connected. Emails and messages still wait for your OK, if you want.",
    lineClass: "mLead",
    say: "Lead dog. I run ahead.\nI still bark before I send.",
    slack: 1.5,
    lead: 0.2,
  },
  {
    value: "short",
    name: "Short leash",
    mode: "Asks first",
    line: "Reads freely, asks you before changing or sending anything. For a bot nobody watches.",
    lineClass: "mShort",
    say: "Fine. I will ask.\nEvery. Single. Time.",
    slack: 1.34,
    lead: 0.3,
  },
  {
    value: "retriever",
    name: "Retriever",
    mode: "Notes only",
    line: "Reads, saves notes and facts, can't act in your apps.",
    lineClass: "mRetriever",
    say: "I fetch facts.\nYour inbox is safe from me.",
    slack: 1.22,
    lead: 0.4,
  },
  {
    value: "watchdog",
    name: "Watchdog",
    mode: "Read only",
    line: "Reads, changes nothing.",
    lineClass: "mWatchdog",
    say: "I watch.\nI touch nothing. Not even the ball.",
    slack: 1.02,
    lead: 0.6,
  },
] as const;

export type LeashValue = (typeof LEASHES)[number]["value"];
