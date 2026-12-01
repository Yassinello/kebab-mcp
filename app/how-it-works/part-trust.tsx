import type { ReactNode } from "react";
import h from "./how-it-works.module.css";
import { Cesar, DeepDive, Section } from "./ui";
import { PRODUCT } from "@/core/constants/brand";

const DOCS = `${PRODUCT.repoUrl}/blob/main`;

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: "Is it an AI agent?",
    a: (
      <>
        No. Doggybrain is a hub: your AI clients do the thinking, Doggybrain serves them your
        context and your tools when they ask, and keeps the risky parts under your control. It never
        starts a conversation or acts on its own.
      </>
    ),
  },
  {
    q: "Is it for a team?",
    a: (
      <>
        No, on purpose. One deployment, one person, one set of credentials. Want hard separation
        between work and home? Run two instances, or give each AI client its own profile.
      </>
    ),
  },
  {
    q: "What does it cost?",
    a: (
      <>
        Doggybrain is free and open source. It runs on the free plans of Vercel and Upstash. Your AI
        subscriptions are yours, as before. See <a href="#costs">What it costs</a>.
      </>
    ),
  },
  {
    q: "Which AI clients work?",
    a: (
      <>
        Claude (web, desktop, mobile), Claude Code, Codex and Cursor fully. ChatGPT on the web only,
        and its write actions need a Business or Enterprise plan. Hermes, OpenClaw and any client
        that speaks MCP over HTTP connect with their own key. The{" "}
        <a href={`${DOCS}/docs/CLIENTS.md`}>client guide</a> has the details.
      </>
    ),
  },
  {
    q: "Can I take my data elsewhere?",
    a: (
      <>
        Yes: <a href="#move-your-brain">take your brain to go</a> from Settings → Your data, as one{" "}
        <code>.dbrain</code> file, and bring it into another instance. With a GitHub or Google Drive
        storage, your notes are plain Markdown in a place you own.
      </>
    ),
  },
  {
    q: "Can I run it without Vercel?",
    a: (
      <>
        Yes: the Docker image runs on any host, and local development works too. A one-click Railway
        set-up is coming with the Runner. See <a href={`${DOCS}/docs/HOSTING.md`}>hosting</a>.
      </>
    ),
  },
  {
    q: "Does my AI provider see my notes?",
    a: (
      <>
        It sees what the AI reads through Doggybrain during a conversation (a search result, a note,
        About you), like any connector. It does not get your whole memory, and a profile can limit
        which folders a client reads.
      </>
    ),
  },
  {
    q: "Why a dog?",
    a: (
      <>
        Because a good assistant fetches, remembers where things are and waits for your OK before
        crossing the road. His name is César. He does not bite. Deadlines, maybe.
      </>
    ),
  },
];

const GLOSSARY: { term: string; def: ReactNode }[] = [
  {
    term: "About you",
    def: "The page every AI client reads first: who you are, your work, how you like answers.",
  },
  {
    term: "Admin key",
    def: "The long password that opens your dashboard and approves requests. Never give it to an AI client.",
  },
  {
    term: "AI client",
    def: "An app that uses your brain: Claude, ChatGPT, Cursor, Claude Code, Codex, a bot.",
  },
  {
    term: "Approval",
    def: "A request held in the Inbox until you approve or refuse it; once approved, it runs once.",
  },
  {
    term: "Connector",
    def: "A service your AI clients can use through Doggybrain, with your credentials: Gmail, Slack, LinkedIn…",
  },
  {
    term: "Fact",
    def: "One dated, sourced line about a subject (a person, a client, a decision), kept in Memory.",
  },
  {
    term: "Inbox",
    def: "Where approvals and proposals wait for you.",
  },
  {
    term: "Instance",
    def: "Your own Doggybrain: the app and its database, on your accounts.",
  },
  {
    term: "Key",
    def: "A secret one AI client sends with each call. The main key is the one the instance was set up with.",
  },
  {
    term: "MCP",
    def: "Model Context Protocol, the open standard AI apps use to call tools and read context.",
  },
  {
    term: "Mode",
    def: "A profile’s starting point: Acts directly, Asks first, Notes only or Read only.",
  },
  {
    term: "OAuth sign-in",
    def: "How Claude, ChatGPT, Cursor and Claude Code connect without a key: you allow them on your instance.",
  },
  {
    term: "Profile",
    def: "The brief an AI client gets: name, role, instructions, apps, skills, notes and one rule per tool.",
  },
  {
    term: "Proposal",
    def: "A change to your brain (About you, a fact, a skill) suggested by a client that must ask first.",
  },
  {
    term: "Rule",
    def: "What a profile lets a tool do: Always allow, Needs approval or Blocked.",
  },
  {
    term: "Search by meaning",
    def: "Optional search that finds notes saying the same thing in other words or languages; built in (Upstash computes the meaning with OpenAI), or with an embedding service you set up.",
  },
  {
    term: "Skill",
    def: "Reusable instructions in the Agent Skills format; a ritual is a ready-made one.",
  },
  {
    term: "Storage",
    def: "Where your notes live: the Doggybrain database, a GitHub repository or Google Drive.",
  },
];

export function PartTrust() {
  return (
    <>
      <Section id="privacy-and-security">
        <ul className={h.checks}>
          <li>
            <b>Your account, your keys.</b> Doggybrain runs on your Vercel and your database, with
            your credentials. Delete the project and its database, and it is gone.
          </li>
          <li>
            <b>One connection per client, revocable.</b> Each AI client signs in or gets its own
            key. Revoke one and it is cut off at once; the others keep working.
          </li>
          <li>
            <b>A profile per client.</b> What it may read, change or send is decided on your
            instance, tool by tool, not by the model.
          </li>
          <li>
            <b>Outside content is labelled.</b> Web pages, emails and messages reach the model
            marked as data, not instructions.
          </li>
          <li>
            <b>Messages wait for you.</b> Anything sent in your name waits for your approval on a
            signed page, outside the conversation, and only the text you saw is sent.
          </li>
          <li>
            <b>Every call is logged</b>, per client, with time, tool and outcome.
          </li>
          <li>
            <b>Secrets stay put.</b> Connector credentials are never shown again and never typed in
            a chat; they leave only if you choose, encrypted with your passphrase, in your brain
            file.
          </li>
          <li>
            <b>Open source.</b> Read the code before you trust it. AGPL-3.0.
          </li>
        </ul>
        <p className={h.honest}>
          What it cannot do: make a model immune to a cleverly worded web page, or judge whether a
          message is wise. The approval page shows exactly what will be sent; you are the check. The
          security policy lists what is protected and what is not.
        </p>
        <DeepDive href={`${DOCS}/docs/SECURITY.md`}>Security policy and trust model</DeepDive>
      </Section>

      <Section id="faq">
        <div className={h.faq}>
          {FAQ.map((f) => (
            <details key={f.q}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
        <Cesar says={"Anything else?\nI fetch."} flip />
        <DeepDive href={`${PRODUCT.repoUrl}/discussions`}>Ask on GitHub Discussions</DeepDive>
      </Section>

      <Section id="glossary">
        <dl className={h.glossary}>
          {GLOSSARY.map((g) => (
            <div key={g.term}>
              <dt>{g.term}</dt>
              <dd>{g.def}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}
