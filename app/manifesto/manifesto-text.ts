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
    text: "I'm Yassine. I'm French, I'm a geek, and on a normal day I talk to more AIs than people.",
  },
  {
    kind: "p",
    text: "Claude to write and think. ChatGPT because half the people I work with live in it. Claude Code and Codex when I build. Then the same apps again at home, on another laptop and on my phone. Each one is brilliant. Not one of them has ever met me.",
  },
  {
    kind: "p",
    text: "So every week I do the same chores. I reconnect my mail, my calendar and my notes, one app at a time. I explain again who I am, what I'm working on, that I like short answers and no meetings before ten. I teach again how I prepare a meeting or write my weekly review, because the skill I polished in one app does not exist in the next. It feels like moving house every Monday and unpacking the same boxes.",
  },
  {
    kind: "p",
    text: "Underneath, there is a quieter problem. Everything I tell these assistants ends up in their kitchen: my projects, my clients, the names of the people I work with. Terms change, settings move, and I'm supposed to trust that my data will only be used the way I would want. I don't want to trust. I want to hold it.",
  },
  {
    kind: "p",
    text: "I'm not asking anyone to give up the AI labs. Their models are extraordinary and I use them every day. I'm asking for a fair split: they bring the intelligence, I keep the context. Who I am, what I know, how I work and the tools I've connected are mine. They should live on my account, and every AI I invite in should read from the same place.",
  },
  {
    kind: "p",
    text: "What convinced me was my own chief of staff, the assistant that sends me a morning brief and remembers what I promised. In one year it moved three times. It started on OpenClaw, then went to Hermes, and today it runs on Claude Code. Each move was a good one: better tools, better models. Each would have meant starting from zero, if its brain had lived inside the runtime.",
  },
  {
    kind: "p",
    text: "It didn't. It lived in Doggybrain. The runtime changed, the brain stayed.",
  },
  { kind: "quote", text: "The runtime is a guest. The brain is home." },
  {
    kind: "p",
    text: "Runtimes will keep changing every few months, and that's fine: that is what progress looks like. Your brain shouldn't have to pack its bags every time.",
  },
  {
    kind: "p",
    text: "So Doggybrain is deliberately boring in the right places. It runs on your own account, on free plans, set up in about ten minutes. It speaks MCP, the plug every serious AI client now understands. Claude, ChatGPT, Codex, Hermes, OpenClaw: one link each, and one leash each. Some act directly, some ask before every move, some only read. Anything sent in your name waits for your OK. Change your mind about one of them, revoke its key, and it's gone, without touching the others.",
  },
  {
    kind: "p",
    text: "It's open source, under the AGPL, because you should be able to read the code of the thing that holds your memory, and because nobody, me included, should be able to quietly close it later.",
  },
  {
    kind: "p",
    text: "A word on being European about it, minus the sermon. I don't think the answer to big platforms is a lecture or one more form to fill in. It's a habit we already have everywhere else: you keep your papers in your own drawer, you choose your bank, you can leave with your things. Owning your data shouldn't be a political statement or a weekend project. It should be the default, and it should take ten minutes.",
  },
  {
    kind: "p",
    text: "And it's simply more efficient. When every AI reads the same page about you, nobody asks who you are. When they all search the same notes, what I told Claude on Tuesday is there for ChatGPT on Thursday. When I improve a skill once, it's better everywhere. That isn't ideology. It's time back.",
  },
  {
    kind: "p",
    text: "Why a dog? Because that's what a good assistant is like. It fetches. It remembers where things are buried. It's glad to see you. It doesn't cross the road without you, and you decide how long the leash is. We named him César, after the chimp in Planet of the Apes who ends up smarter than everyone around him. Ours kept his manners. For now.",
  },
  {
    kind: "p",
    text: "Doggybrain isn't finished. Search will get sharper, more places to keep your notes are coming, and a Runner will let your assistant work while you sleep. The principle won't move: your brain is yours, it lives on your account, and it goes wherever you go.",
  },
  { kind: "p", text: "Adopt him. Teach him once. Take him everywhere." },
];

export const SIGNATURE = { name: "Yassine Hamou Tahra", role: "Founder of Doggybrain" };
