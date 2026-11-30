/**
 * The manifesto, one entry per block, in reading order. The same text is
 * in docs/manifesto.md for review (a test keeps them in step).
 *   - `p`: a paragraph;
 *   - `quote`: the one line set big, in the middle.
 */
export type ManifestoBlock = { kind: "p" | "quote"; text: string };

export const MANIFESTO_TITLE = "Your brain should stay home.";

export const MANIFESTO: ManifestoBlock[] = [
  {
    kind: "p",
    text: "I'm Yassine. On a normal day I talk to more AIs than people: Claude to think, ChatGPT because half my clients live in it, Codex and Claude Code when I build. Each one is brilliant. Not one of them has ever met me.",
  },
  {
    kind: "p",
    text: "So I repeat myself. Who I am, what I'm working on, how I like things done. I reconnect the same mail and calendar in every app, and the skill I polished in one doesn't exist in the next.",
  },
  {
    kind: "p",
    text: "That's the annoying part. The serious part is underneath. For twenty years, platforms learned what we click. Assistants learn what we think: our doubts, our projects, our health, the people we work with, the decisions we haven't made yet. It is the most intimate record of a person ever put together, and it is being put together inside a handful of companies.",
  },
  {
    kind: "p",
    text: "Memory is becoming their moat. The more an assistant knows you, the harder it is to leave, and the longer you stay, the more it knows. Terms change, ads arrive, models are retired, and your context follows their business, not yours. Now agents act in our name: they send the email, book the meeting, move the money. Who holds the keys is no longer an abstract question.",
  },
  {
    kind: "p",
    text: "I'm not giving up the AI labs. Their models are extraordinary and I use them every day. I want a fair split: they bring the intelligence, I keep the context. Who I am, what I know, how I work and the tools I've connected should live on my account, and every AI I invite in should read from the same place, on a leash I choose.",
  },
  {
    kind: "p",
    text: "My own chief of staff made the case for me. In one year it ran on OpenClaw, then Hermes, then Claude Code. Each move was a good one, and each would have meant starting from zero. It didn't: its brain lived in Doggybrain.",
  },
  { kind: "quote", text: "The runtime is a guest. The brain is home." },
  {
    kind: "p",
    text: "So Doggybrain is deliberately boring in the right places. Your account, free plans, ten minutes to set up. One link per AI, one leash each: some act, some ask first, some only read. Anything sent in your name waits for your OK. It's open source under the AGPL, because you should be able to read the code that holds your memory, and nobody, me included, should be able to quietly close it later.",
  },
  {
    kind: "p",
    text: "Owning your data shouldn't be a political statement or a weekend project. We already keep our papers in our own drawer, choose our bank, leave with our things. Our second brain deserves the same habit. And it's simply efficient: what I tell Claude on Tuesday, ChatGPT knows on Thursday.",
  },
  {
    kind: "p",
    text: "Why a dog? It fetches, it remembers where things are buried, and it never crosses the road without you. You decide how long the leash is.",
  },
  { kind: "p", text: "Adopt him. Teach him once. Take him everywhere." },
];

export const SIGNATURE = { name: "Yassine Hamou Tahra", role: "Founder of Doggybrain" };
