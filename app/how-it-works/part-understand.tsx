import { ArchitectureDiagram } from "./architecture-diagram";
import h from "./how-it-works.module.css";
import { Callout, DeepDive, Section, Sub } from "./ui";
import { PRODUCT } from "@/core/constants/brand";

const DOCS = `${PRODUCT.repoUrl}/blob/main`;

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

const PARTS = [
  {
    name: "Your Doggybrain app",
    body: (
      <>
        A Next.js app built from your own copy of the code. On Vercel it runs as serverless
        functions on your account; anywhere else, as a Docker image. It serves three things: the MCP
        endpoint your AI clients call (<code>/api/mcp</code>), the dashboard you use (
        <code>/config</code>, opened with your admin key) and the sign-in page AI clients send you
        to.
      </>
    ),
  },
  {
    name: "Its database",
    body: (
      <>
        An Upstash Redis database, created with the deploy on the free plan. It keeps About you,
        skills, profiles, AI client keys, the connector credentials you save in the dashboard,
        settings, the Inbox, recent activity and the keywords index. In Docker, a file on a volume
        can replace it.
      </>
    ),
  },
  {
    name: "Your notes",
    body: (
      <>
        Markdown notes and facts, in one of three places you choose in Memory → Storage: the
        database above (nothing to set up), a GitHub repository you own, or a folder of your Google
        Drive. The last two open in Obsidian.
      </>
    ),
  },
  {
    name: "The search indexes",
    body: (
      <>
        A <b>keywords index</b>, always on, kept in the database: every note cut into passages.
        Optionally a <b>meaning index</b>, so a question finds notes that say the same thing in
        other words or another language: built into that same database (Upstash computes the meaning
        with OpenAI), or, as advanced options, Upstash Vector or Cloudflare Workers AI. Off until
        you flip one switch.
      </>
    ),
  },
  {
    name: "Connectors",
    body: (
      <>
        Google Workspace, Slack, Notion, GitHub Issues, Linear, Airtable, LinkedIn and WhatsApp
        (through Unipile), a real browser (Browserbase), paywalled articles, webhooks, and any HTTP
        API as a tool. Each one turns on when you give it credentials, which stay on your instance.
      </>
    ),
  },
  {
    name: "AI clients",
    body: (
      <>
        Anything that speaks MCP over HTTPS. Claude, ChatGPT, Cursor and Claude Code can sign in
        (OAuth, with PKCE): you approve them on your own instance and pick their profile. Others get
        their own key, sent as a Bearer token. Each client can be moved, suspended or revoked on its
        own.
      </>
    ),
  },
];

const LEAVES = [
  {
    who: "Your AI provider (Anthropic, OpenAI…)",
    what: "What the AI reads through Doggybrain: About you, a skill, a note, a search result.",
    when: "When the client calls a tool. It becomes part of that conversation, as with any connector.",
  },
  {
    who: "The services you connect (Google, Slack, Notion…)",
    what: "The requests your AI asks for, sent with your credentials.",
    when: "When a connector tool runs, and only for connectors you set up.",
  },
  {
    who: "Upstash and OpenAI, or Cloudflare",
    what: "The passages of your notes, and the words of each search.",
    when: "Only if you turn on search by meaning. The switch names the services first.",
  },
  {
    who: "GitHub or Google Drive",
    what: "Your notes.",
    when: "Only if you store your notes there.",
  },
  {
    who: "GitHub (the public Doggybrain repository)",
    what: "Nothing about you: your instance reads which release is the latest.",
    when: "Once a day, and when you check for updates.",
  },
];

export function PartUnderstand() {
  return (
    <>
      <Section id="in-one-minute">
        <p>
          Doggybrain is a small server you run on your own account. Every AI client you use connects
          to it with one link, using MCP, the standard plug AI apps already speak. From then on they
          all share the same four things:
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
          It is a hub, not an agent: Claude, ChatGPT or Codex do the thinking. Doggybrain hands them
          your context and your tools when they ask, and each AI client gets a{" "}
          <a href="#profiles">leash</a> you choose: what it may read, write or send, and what waits
          for your OK in your <a href="#inbox">Inbox</a>.
        </p>
        <ul className={h.facts}>
          <li>Open source, AGPL-3.0</li>
          <li>On your Vercel and Upstash free plans</li>
          <li>About 10 minutes, no code</li>
        </ul>
      </Section>

      <Section id="architecture">
        <p>
          Everything runs on accounts you own. Your AI clients at the top, your Doggybrain in the
          middle, its database, your notes and your apps underneath. No server of ours sits in
          between, and there is no Doggybrain account to create.
        </p>
        <figure className={h.figure}>
          <ArchitectureDiagram />
          <figcaption>
            One link per AI client, one brain on your account, your data where you choose.
          </figcaption>
        </figure>
        <Sub id="the-parts">The parts</Sub>
        <dl className={h.parts}>
          {PARTS.map((p) => (
            <div key={p.name}>
              <dt>{p.name}</dt>
              <dd>{p.body}</dd>
            </div>
          ))}
        </dl>
        <DeepDive href={`${DOCS}/docs/ARCHITECTURE.md`}>Architecture, for developers</DeepDive>
      </Section>

      <Section id="a-requests-journey">
        <p>
          What happens when you ask Claude to <q>save this as a note</q>, step by step. Every tool
          call takes the same road, whatever the client.
        </p>
        <ol className={h.journey}>
          <li>
            <b>The AI asks.</b> Claude decides a tool would help and calls <code>vault_write</code>{" "}
            on your Doggybrain, over HTTPS, with its sign-in token.
          </li>
          <li>
            <b>Doggybrain recognises the client.</b> The token says which AI client is calling, and
            the client is on one <a href="#profiles">profile</a>: its role, its instructions, and
            one rule per tool.
          </li>
          <li>
            <b>The profile decides.</b> The rule for that tool is one of three:
            <ul className={h.fork}>
              <li>
                <b>Always allow</b>
                <span>The tool runs now and Claude gets the result.</span>
              </li>
              <li>
                <b>Needs approval</b>
                <span>
                  Nothing runs. The exact request goes to your <a href="#inbox">Inbox</a>; Claude is
                  told to wait. Approve, and Claude’s next call runs exactly what you saw, once.
                </span>
              </li>
              <li>
                <b>Blocked</b>
                <span>Claude does not even see the tool.</span>
              </li>
            </ul>
          </li>
          <li>
            <b>It is written down.</b> The call appears in <a href="#activity">Activity</a>, with
            the client, the time and what came of it.
          </li>
        </ol>
        <p>Three cases take a longer road on purpose:</p>
        <ul className={h.checks}>
          <li>
            <b>Messages in your name</b> (Gmail, Slack, Google Chat, LinkedIn, WhatsApp) always wait
            for your OK on a signed approval page, whatever the profile.
          </li>
          <li>
            <b>Changes to your brain</b> asked by a client that must ask first (a fact, a line of
            About you, a new skill) become <b>proposals</b> in the Inbox, which you accept, edit or
            refuse.
          </li>
          <li>
            <b>Settings changes</b> proposed in a conversation give you a link: you read what will
            change and confirm in your browser, within 15 minutes.
          </li>
        </ul>
      </Section>

      <Section id="what-leaves-your-account">
        <p>
          Your instance stores everything on your own Vercel and Upstash accounts. Here is all that
          goes elsewhere, and when.
        </p>
        <div
          className={h.tableWrap}
          tabIndex={0}
          role="group"
          aria-label="What leaves your account"
        >
          <table className={h.table}>
            <caption className={h.srOnly}>What leaves your account</caption>
            <thead>
              <tr>
                <th scope="col">To</th>
                <th scope="col">What</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {LEAVES.map((l) => (
                <tr key={l.who}>
                  <th scope="row">{l.who}</th>
                  <td>{l.what}</td>
                  <td>{l.when}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Callout kind="tip" title="Nothing to us">
          <p>
            No telemetry, no analytics, no account with us. Connector credentials are never shown
            again in the dashboard, and a brain file carries them only if you choose, encrypted with
            your passphrase.
          </p>
        </Callout>
        <DeepDive
          href={`${DOCS}/docs/SECURITY.md#3b-bis-search-by-meaning-what-leaves-the-instance-msr-03`}
        >
          Search by meaning: what each provider keeps
        </DeepDive>
      </Section>
    </>
  );
}
