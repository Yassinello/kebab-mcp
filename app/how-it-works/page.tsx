import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Dog } from "../landing/art";
import { VERCEL_DEPLOY_BUTTON_URL } from "../landing/deploy-url";
import { getGitHubStars } from "../landing/github-stars";
import { LEASHES } from "../landing/leashes";
import { showcaseOnly } from "../landing/showcase-gate";
import { SiteShell } from "../landing/site-shell";
import { ArchitectureDiagram } from "./architecture-diagram";
import { COCKPIT_SHOTS, type CockpitShot } from "./cockpit-shots";
import DocsNav from "./docs-nav";
import h from "./how-it-works.module.css";
import { PRODUCT } from "@/core/constants/brand";

export const dynamic = "force-dynamic";

const TITLE = "How it works — Doggybrain";
const DESCRIPTION =
  "How Doggybrain works: one self-hosted brain for every AI client. The architecture, the cockpit, profiles and the leash, memory and search, a 10-minute set-up, privacy and security.";

export const metadata: Metadata = {
  metadataBase: new URL(PRODUCT.siteUrl),
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/how-it-works" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/how-it-works",
    siteName: PRODUCT.name,
    type: "article",
  },
};

const DOCS = `${PRODUCT.repoUrl}/blob/main`;

/** César, small, with a line to say. Decoration: hidden from assistive tech. */
function Cesar({ says, flip = false }: { says: string; flip?: boolean }) {
  return (
    <div className={flip ? `${h.cesar} ${h.cesarFlip}` : h.cesar} aria-hidden="true">
      <span className={h.bubble}>{says}</span>
      <span className={h.dogBox}>
        <Dog />
      </span>
    </div>
  );
}

function Section({
  id,
  title,
  kicker,
  children,
}: {
  id: string;
  title: string;
  kicker: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={h.section} aria-labelledby={`${id}-title`}>
      <p className={h.kicker}>{kicker}</p>
      <h2 id={`${id}-title`}>
        <a href={`#${id}`} className={h.anchor}>
          {title}
        </a>
      </h2>
      {children}
    </section>
  );
}

function DeepDive({ href, children }: { href: string; children: ReactNode }) {
  return (
    <p className={h.deep}>
      <a href={href}>{children}</a>
    </p>
  );
}

function Shot({ shot, index }: { shot: CockpitShot; index: number }) {
  return (
    <figure className={h.shot} aria-labelledby={`shot-${shot.id}`}>
      <div className={h.shotFrame}>
        <img
          src={shot.src}
          alt={shot.alt}
          width={shot.width}
          height={shot.height}
          loading={index === 0 ? "eager" : "lazy"}
          decoding="async"
        />
        {shot.notes.map((n, i) => (
          <span
            key={n.text}
            className={h.pin}
            style={{ left: `${n.x}%`, top: `${n.y}%` }}
            aria-hidden="true"
          >
            {i + 1}
          </span>
        ))}
      </div>
      <figcaption id={`shot-${shot.id}`}>
        <b>{shot.title}.</b> {shot.caption}
        <ol className={h.notes}>
          {shot.notes.map((n) => (
            <li key={n.text}>{n.text}</li>
          ))}
        </ol>
      </figcaption>
    </figure>
  );
}

const FOUR = [
  {
    name: "About you",
    body: "Who you are, what you work on, how you like answers. Every AI reads the same page.",
  },
  {
    name: "Memory",
    body: "Notes and dated facts any AI can read and add to. Say it once in Claude, ChatGPT knows it.",
  },
  {
    name: "Skills",
    body: "Your rituals (morning brief, meeting prep, weekly review) in the open Agent Skills format. Teach once.",
  },
  {
    name: "Connectors",
    body: "The tools your AI apps lack or keep to themselves: LinkedIn, WhatsApp, a real browser, any HTTP API.",
  },
];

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
        subscriptions are yours, as before.
      </>
    ),
  },
  {
    q: "Which AI clients work?",
    a: (
      <>
        Claude (web, desktop, mobile), Claude Code, Codex and Cursor fully. ChatGPT on the web only,
        and write actions there need a Business or Enterprise plan. Hermes, OpenClaw and any client
        that speaks MCP over HTTP connect with their own key. The{" "}
        <a href={`${DOCS}/docs/CLIENTS.md`}>client guide</a> has the details.
      </>
    ),
  },
  {
    q: "Can I take my data elsewhere?",
    a: (
      <>
        Yes. Settings exports your profiles, skills, notes and settings (secrets excluded) and
        imports them on another instance. With a GitHub vault, your notes are plain Markdown in a
        repository you own.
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
    q: "How do I stay up to date?",
    a: (
      <>
        Overview tells you when a release is out. Add a GitHub token in Settings and{" "}
        <b>Update now</b> installs it in one click; Vercel redeploys on its own.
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

export default async function HowItWorksPage() {
  await showcaseOnly();
  const stars = await getGitHubStars();
  return (
    <SiteShell page="how-it-works" stars={stars}>
      <div className={h.docs}>
        <aside className={h.side}>
          <DocsNav />
        </aside>

        <article className={h.content}>
          <header className={h.hero}>
            <p className={h.kicker}>How it works</p>
            <h1>One brain. Every AI client. On your leash.</h1>
            <p className={h.lede}>
              Everything you need to know about Doggybrain on one page: what it is, how it fits
              together, what you hold and how to set it up in about ten minutes. For the deep dives,
              the <a href={`${PRODUCT.repoUrl}#readme`}>documentation lives on GitHub</a>.
            </p>
            <Cesar says="Sit. Read this first." />
          </header>

          <Section id="in-one-minute" kicker="01" title="In one minute">
            <p>
              Doggybrain is a small server you run on your own account. Every AI client you use
              connects to it with one link, using MCP, the standard plug AI apps already speak. From
              then on they all share the same four things:
            </p>
            <ul className={h.cards}>
              {FOUR.map((f) => (
                <li key={f.name} className={h.card}>
                  <h3>{f.name}</h3>
                  <p>{f.body}</p>
                </li>
              ))}
            </ul>
            <p>
              It is a hub, not an agent: Claude, ChatGPT or Codex do the thinking. Doggybrain hands
              them your context and your tools when they ask, and each AI client gets a{" "}
              <a href="#profiles-and-the-leash">leash</a> you choose: what it may read, write or
              send, and what waits for your OK.
            </p>
            <ul className={h.facts}>
              <li>Open source, AGPL-3.0</li>
              <li>On your Vercel and Upstash free plans</li>
              <li>About 10 minutes, no code</li>
            </ul>
          </Section>

          <Section id="architecture" kicker="02" title="Architecture">
            <p>
              Four layers, all yours. Your AI clients at the top, your Doggybrain in the middle,
              your storage and your apps underneath. No server of ours sits in between.
            </p>
            <figure className={h.figure}>
              <ArchitectureDiagram />
              <figcaption>
                One link per AI client, one brain on your account, your data where you choose.
              </figcaption>
            </figure>
            <h3>What never leaves your account</h3>
            <ul className={h.checks}>
              <li>
                <b>About you, your notes and your skills</b> live in your instance&apos;s database
                (Upstash, created with the deploy) or in a GitHub repository you own.
              </li>
              <li>
                <b>Your connector keys</b> are stored in your database or your Vercel settings,
                never shown again in the dashboard and never included in an export.
              </li>
              <li>
                <b>Your keyword search index</b> is built and kept in your own database.
              </li>
              <li>
                <b>No telemetry.</b> Nothing about you is sent to us, and there is no Doggybrain
                account to create.
              </li>
            </ul>
            <p className={h.honest}>
              Honest small print: what an AI client reads through Doggybrain is part of your
              conversation with that AI provider, as with any connector. Search by meaning is off
              until you turn it on; then the passages of your notes go to the embedding service, and
              the screen tells you which one before anything is sent.
            </p>
            <DeepDive href={`${DOCS}/docs/ARCHITECTURE.md`}>Architecture, for developers</DeepDive>
          </Section>

          <Section id="the-cockpit" kicker="03" title="The cockpit">
            <p>
              Your Doggybrain comes with a dashboard at <code>/config</code>, open only with your
              admin key. Here are four of its pages, from a demo instance.
            </p>
            {COCKPIT_SHOTS.map((shot, i) => (
              <Shot key={shot.id} shot={shot} index={i} />
            ))}
            <DeepDive href={`${DOCS}/content/docs/overview.md`}>The dashboard, tab by tab</DeepDive>
          </Section>

          <Section id="profiles-and-the-leash" kicker="04" title="Profiles and the leash">
            <p>
              Connecting an AI client means choosing its <b>profile</b>. A profile carries
              everything that client gets: its name and role, its instructions, the apps and
              accounts it may use, the skills it sees, the folders of notes it can read and write,
              and one permission per tool. One profile can serve as many clients as you like.
            </p>
            <p>Every profile starts from one of four modes. Four leash lengths:</p>
            <ul className={h.leashes}>
              {LEASHES.map((l) => (
                <li key={l.value} className={h.leash}>
                  <p className={h.leashName}>
                    <b>{l.name}</b>
                    <span>{l.mode}</span>
                  </p>
                  <p>{l.line}</p>
                </li>
              ))}
            </ul>
            <h3>Then, tool by tool</h3>
            <p>Like in Claude, each tool of a profile is set to one of three states:</p>
            <dl className={h.rules}>
              <div>
                <dt>Always allow</dt>
                <dd>The tool runs when the AI calls it.</dd>
              </div>
              <div>
                <dt>Needs approval</dt>
                <dd>
                  Nothing runs yet. The request lands in your <b>Inbox</b> with the exact arguments;
                  you approve or refuse, and only what you saw is executed, once.
                </dd>
              </div>
              <div>
                <dt>Blocked</dt>
                <dd>The AI does not even see the tool.</dd>
              </div>
            </dl>
            <p>
              Emails and messages sent through Doggybrain (Gmail, Slack, LinkedIn, WhatsApp) wait
              for your OK on a signed page outside the chat, whatever the mode. A client that only
              proposes (a fact, an edit of About you, a new skill) sends a proposal to the Inbox
              instead. Some limits cannot be loosened: an Asks first profile never deletes anything,
              and never sends without you.
            </p>
            <Cesar says={"Your leash.\nYour rules."} flip />
            <DeepDive href={`${DOCS}/docs/SECURITY.md#access-levels`}>
              Modes and permissions, in detail
            </DeepDive>
          </Section>

          <Section id="memory-and-search" kicker="05" title="Memory and search">
            <p>
              Memory is notes any AI can read and add to: meeting notes, articles saved for later,
              handoffs between clients. Alongside them, <b>facts</b>: one dated, sourced line at a
              time (who someone is, what they prefer, what was decided), found again from any
              client.
            </p>
            <h3>Where your notes live</h3>
            <ul className={h.checks}>
              <li>
                <b>Built in</b>: in your instance&apos;s database, nothing to set up.
              </li>
              <li>
                <b>A GitHub repository</b>: plain Markdown you own, Obsidian-friendly.
              </li>
              <li>
                <b>Google Drive</b>: a folder in your Drive, synced to your computer if you like.
                You can move your notes between storages from Memory → Storage.
              </li>
            </ul>
            <h3>How it finds things</h3>
            <p>
              <b>By keywords, always.</b> Doggybrain keeps its own index of every note, cut into
              passages, in your database. Your AI gets the best passage of each note, not a pile of
              files, and when nothing matches, it hears <q>Nothing relevant found</q> instead of a
              guess.
            </p>
            <p>
              <b>By meaning, if you want.</b> One switch in Memory → Search adds search by meaning,
              so a question in French can find a note written in English. Before you turn it on, the
              screen says which service receives the text and what it keeps. Turn it off and the
              calls stop.
            </p>
            <p>
              Notes written by an assistant, and content from outside (a web page, an email), stay
              labelled as such, so a model reads them as data, not as orders.
            </p>
            <DeepDive href={`${DOCS}/content/docs/storage.md`}>Storage and durability</DeepDive>
          </Section>

          <Section id="set-up" kicker="06" title="Set up">
            <div className={h.deploy}>
              <div>
                <p className={h.deployLead}>Adopt him: about 10 minutes, no code.</p>
                <p>You need a GitHub account and a free Vercel account.</p>
              </div>
              <a className={h.deployButton} href={VERCEL_DEPLOY_BUTTON_URL}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path d="M12 3l10 18H2z" />
                </svg>
                Deploy with Vercel
              </a>
            </div>
            <ol className={h.steps}>
              <li>
                <h3>Deploy</h3>
                <p>
                  The button creates a copy of Doggybrain in your GitHub account, a Vercel project
                  and a free Upstash database, then deploys. The copy is not a fork, so you can make
                  it private.
                </p>
              </li>
              <li>
                <h3>Open /welcome</h3>
                <p>
                  Open your new address. <b>Initialize this instance</b> mints your admin key: it
                  opens your dashboard. Keep it like a password, and never paste it into an AI
                  client.
                </p>
              </li>
              <li>
                <h3>Name your assistant</h3>
                <p>
                  Your AI clients start on one profile. Give it a name and a role (say, Captain,
                  chief of staff): that is what they call it. You can change both later in Profiles.
                </p>
              </li>
              <li>
                <h3>Connect Claude</h3>
                <p>
                  Click <b>Connect Claude</b>: Claude opens with your address filled in. Add,
                  connect, sign in, pick the profile, Allow. By hand: Settings → Connectors → Add
                  custom connector, with your address followed by <code>/api/mcp</code>. Works on
                  the web, desktop and mobile apps.
                </p>
              </li>
              <li>
                <h3>Connect ChatGPT</h3>
                <p>
                  On the web, add a custom MCP connector with the same address and sign in. Custom
                  connectors only run in ChatGPT on the web, and their write actions need a Business
                  or Enterprise plan: elsewhere, expect read-only use.
                </p>
              </li>
              <li>
                <h3>Say the phrase</h3>
                <p>
                  In a new conversation: <q>Set up my Doggybrain</q>. A short interview writes About
                  you and suggests the rituals that fit your week. Connector secrets are never typed
                  in the chat: Claude gives you a link to the right form.
                </p>
              </li>
            </ol>
            <p>
              Claude Code, Codex, Cursor, Hermes, OpenClaw and the rest connect the same way, by
              sign-in or with their own key from <b>AI clients → Connect a client</b>.
            </p>
            <div className={h.soon}>
              <p className={h.soonTag}>Coming soon</p>
              <h3>Railway and the Runner</h3>
              <p>
                An optional one-click set-up on Railway, with no repository of your own, and the
                Runner: your assistant on Telegram, working at set times (a 9:00 brief, a Monday
                review) under an Asks first profile. Until then, the{" "}
                <a href={`${DOCS}/docs/CHIEF-OF-STAFF.md`}>chief-of-staff kit</a> does it with some
                command-line work.
              </p>
            </div>
            <Cesar says="Take me home." />
            <DeepDive href={`${DOCS}/docs/CONNECT-CLAUDE.md`}>
              Step by step, with screenshots of each client
            </DeepDive>
          </Section>

          <Section id="privacy-and-security" kicker="07" title="Privacy and security">
            <ul className={h.checks}>
              <li>
                <b>Your account, your keys.</b> Doggybrain runs on your Vercel and your database,
                with your credentials. Delete the project and its database, and it is gone.
              </li>
              <li>
                <b>One key per client, revocable.</b> Each AI client signs in or gets its own key.
                Revoke one and it is cut off at once; the others keep working.
              </li>
              <li>
                <b>Outside content is labelled.</b> Web pages, emails and messages reach the model
                marked as data, not instructions.
              </li>
              <li>
                <b>Messages wait for you.</b> Anything sent in your name waits for your approval on
                a signed page, outside the conversation.
              </li>
              <li>
                <b>Every call is logged</b>, per client, with time, tool and status.
              </li>
              <li>
                <b>Open source.</b> Read the code before you trust it. AGPL-3.0.
              </li>
            </ul>
            <p className={h.honest}>
              What it cannot do: make a model immune to a cleverly worded web page, or judge whether
              a message is wise. The approval page shows exactly what will be sent; you are the
              check. The security policy lists what is protected and what is not.
            </p>
            <DeepDive href={`${DOCS}/docs/SECURITY.md`}>Security policy and trust model</DeepDive>
          </Section>

          <Section id="faq" kicker="08" title="FAQ">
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
        </article>
      </div>
    </SiteShell>
  );
}
