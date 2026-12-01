import { LEASHES } from "../landing/leashes";
import h from "./how-it-works.module.css";
import { SHOTS } from "./shots";
import { Callout, Cesar, DeepDive, Figure, Section, Sub, Where } from "./ui";
import { PRODUCT } from "@/core/constants/brand";

const DOCS = `${PRODUCT.repoUrl}/blob/main`;

export function PartUse() {
  return (
    <>
      <Section id="overview">
        <p>
          Your dashboard lives at <code>/config</code> on your instance and opens with your admin
          key. The sidebar has three groups: <b>Overview, Inbox, Activity</b> for what is happening;{" "}
          <b>Your brain</b> (About you, Skills, Memory, Connectors); and <b>Access</b> (Profiles, AI
          clients). Settings and these docs sit at the bottom.
        </p>
        <Figure
          shot={SHOTS.overview}
          caption={
            <>
              <b>Overview.</b> What your assistants are doing, and what every AI client knows about
              you.
            </>
          }
        />
        <p>
          From top to bottom: what waits for your OK; <b>Your assistants</b>, the clients on an Asks
          first profile that work without you (alive or not, what they did today, their daily
          budget); <b>Your Doggybrain</b>, with a Getting started checklist until you are done; and{" "}
          <b>This week</b>, the tool calls, top skills and busiest clients.
        </p>
      </Section>

      <Section id="inbox">
        <p>
          Where the leash is held. Two kinds of cards wait here, and the sidebar counter tells you
          how many.
        </p>
        <Figure
          shot={SHOTS.inbox}
          caption={
            <>
              <b>Inbox.</b> Actions to approve, and proposed changes to your brain.
            </>
          }
        />
        <Sub id="approvals">Actions to approve</Sub>
        <p>
          A client called a tool its profile marks <b>Needs approval</b>. The card shows the
          profile, the client, the tool and its exact arguments, and when the request expires (15
          minutes by default). <b>Approve</b> lets the client’s next call run exactly these
          arguments, once; anything it changes is ignored. <b>Refuse</b>, and nothing happens.{" "}
          <b>Open the full preview</b> shows the same request on its own page.
        </p>
        <p>
          Messages in your name (an email, a Slack or WhatsApp message, a LinkedIn post) go through
          the same kind of approval, on a signed page linked from the conversation, whatever the
          profile.
        </p>
        <p>
          <b>Or right in the conversation.</b> When the AI client can ask you itself (MCP
          elicitation, in clients that speak the 2026 protocol), the request appears in the chat
          with the same details: approve it there and it runs at once, exactly as shown, once;
          decline it and nothing happens. Clients that cannot ask you fall back to the Inbox. Each
          profile chooses under <b>Where do I approve?</b>: in the AI client (recommended) or in the
          Inbox. An Asks first profile, meant for clients nobody watches, always uses the Inbox. A
          decision made in the client shows in Activity as “in the AI client”.
        </p>
        <Sub id="proposals">Proposals</Sub>
        <p>
          A client that must ask first does not change your brain directly: a new line for About
          you, a fact, a skill arrive as a <b>proposal</b>, shown as a diff, with hidden characters
          made visible. <b>Accept</b>, <b>Edit, then accept</b>, or <b>Refuse</b>. Several new facts
          can be accepted at once.
        </p>
        <Callout kind="tip" title="Open the Inbox from your own bookmark">
          <p>
            Approve from your dashboard rather than from a link an assistant relays: a link in a
            conversation could imitate your instance.
          </p>
        </Callout>
      </Section>

      <Section id="about-you">
        <p>
          What every AI client knows about you, so you never repeat it: who you are, what you work
          on, how you like answers. Plain Markdown, usually written for you by “Set up my
          Doggybrain”.
        </p>
        <Figure
          shot={SHOTS.aboutYou}
          caption={
            <>
              <b>About you.</b> Write it here, or point it at a note of your memory.
            </>
          }
        />
        <ul className={h.checks}>
          <li>
            <b>Write it here</b> or <b>Use a note</b> (for example a file you keep in Obsidian).
          </li>
          <li>
            <b>History</b> keeps the last 50 versions; restore one in a click.
          </li>
          <li>
            A client can add to it when you ask (<q>remember that I prefer Telegram</q>). On an Asks
            first profile, that becomes a proposal in the Inbox.
          </li>
          <li>
            A profile can add its own <b>instructions</b> on top of About you, or leave it out: see{" "}
            <a href="#profiles">Profiles</a>.
          </li>
        </ul>
        <Where>
          Moving About you with the rest of your brain to another instance is in{" "}
          <b>Settings → Your data</b>: <a href="#move-your-brain">Take your brain elsewhere</a>.
        </Where>
      </Section>

      <Section id="skills">
        <p>
          One library of skills for every client, in the open Agent Skills format (a{" "}
          <code>SKILL.md</code> and its files), the one Claude, ChatGPT, Codex and Claude Code use.
          Write a skill once, use it everywhere.
        </p>
        <Figure
          shot={SHOTS.skills}
          caption={
            <>
              <b>Skills.</b> Your library, with tags, versions and when each skill was last used.
            </>
          }
        />
        <Sub id="add-a-skill">Add a skill</Sub>
        <p>
          <b>Add a skill</b> offers five ways: <b>Write one</b>, <b>From a template</b> (the
          rituals: remember, morning brief, meeting prep, weekly review, read later, handoff, and
          two for a chief of staff), <b>Import a file</b> (a <code>SKILL.md</code> or a{" "}
          <code>.zip</code> from Claude, ChatGPT or a Git repository), <b>From a URL</b>, and{" "}
          <b>Compose from a tool</b>. Every save is a new version; roll back from a skill’s page.
        </p>
        <Sub id="skills-in-every-client">In every client</Sub>
        <ul className={h.checks}>
          <li>
            <b>Every client</b> lists and loads skills on demand over MCP; they also show up as
            slash commands where the client supports MCP prompts.
          </li>
          <li>
            <b>claude.ai and ChatGPT</b>: upload the Doggybrain skill once; it always loads the live
            version.
          </li>
          <li>
            <b>Claude Code and Codex</b>: a one-line command copies the whole library into{" "}
            <code>~/.claude/skills</code> or <code>~/.codex/skills</code>.
          </li>
          <li>
            <b>Per profile</b>: tag skills (<code>work</code>, <code>perso</code>…) and let a
            profile see only some tags.
          </li>
        </ul>
        <p>
          A client can propose a new skill or a new version; it waits in the Inbox, shown in full,
          until you accept it.
        </p>
        <DeepDive href={`${DOCS}/content/docs/skills.md`}>Authoring skills</DeepDive>
      </Section>

      <Section id="memory">
        <p>
          Notes any AI can read and add to (meeting notes, articles saved for later, handoffs
          between clients) and <b>facts</b>: one dated, sourced line at a time about a person, a
          client or a decision, found again from any client. Memory has three tabs.
        </p>
        <Sub id="memory-notes">Notes</Sub>
        <Figure
          shot={SHOTS.memoryNotes}
          caption={
            <>
              <b>Memory → Notes.</b> Facts by subject, notes by folder, and who wrote each one.
            </>
          }
        />
        <p>
          Search, browse by folder, read, edit or delete. Facts are grouped by subject. Notes
          written by an AI client carry a label, and an assistant on an Asks first profile writes
          only in its own folder, under <code>Agents/</code>. Content from outside (a saved web
          page) stays marked as such, so a model reads it as data, not orders.
        </p>
        <Sub id="memory-search">Search</Sub>
        <Figure
          shot={SHOTS.memorySearch}
          caption={
            <>
              <b>Memory → Search.</b> The keywords index, always on; search by meaning, off until
              you turn it on.
            </>
          }
        />
        <p>
          <b>By keywords, always.</b> Doggybrain keeps its own index of every note, cut into
          passages, in your database. Your AI gets the best passage of each note, not a pile of
          files. <b>Reindex</b> rebuilds it; notes changed outside Doggybrain (in Obsidian) are
          picked up at the next search, at most once an hour.
        </p>
        <p>
          <b>By meaning, if you want.</b> Flip <b>Understand meaning, not just words</b>. That is
          all: no account, key or redeploy — Doggybrain uses the Upstash database it already has,
          and the note next to the switch tells you that your notes&apos; text goes to Upstash and
          OpenAI to compute their meaning. The first indexing shows its progress. A question in
          French can then find a note in English, and when nothing matches, your AI hears{" "}
          <q>Nothing relevant found</q> instead of a guess. If your database cannot do it, the
          screen says why and offers the advanced options (Upstash Vector or Cloudflare Workers AI,
          with keys you paste). Turn it off and the calls stop; you can also delete what was stored.
        </p>
        <Sub id="memory-storage">Storage</Sub>
        <Figure
          shot={SHOTS.memoryStorage}
          caption={
            <>
              <b>Memory → Storage.</b> Where your notes live, and how to move them.
            </>
          }
        />
        <div
          className={h.tableWrap}
          tabIndex={0}
          role="group"
          aria-label="Where your notes can live"
        >
          <table className={h.table}>
            <caption className={h.srOnly}>Where your notes can live</caption>
            <thead>
              <tr>
                <th scope="col">Storage</th>
                <th scope="col">Good for</th>
                <th scope="col">Obsidian</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Doggybrain database</th>
                <td>Nothing to set up (the default)</td>
                <td>No</td>
              </tr>
              <tr>
                <th scope="row">GitHub repository</th>
                <td>Plain Markdown with the full history of every change</td>
                <td>Yes, with the Obsidian Git plugin</td>
              </tr>
              <tr>
                <th scope="row">Google Drive</th>
                <td>No GitHub needed; a folder of your Drive</td>
                <td>Yes, with Google Drive for desktop</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          <b>GitHub</b>: create a fine-grained token for one repository with{" "}
          <b>Contents: read and write</b>, paste it under GitHub repository → <b>Set up</b>, pick
          the repository (and a folder if you like), save and <b>Test access</b>.{" "}
          <b>Google Drive</b>: connect Google with storage access from the same screen, paste the
          new refresh token in Connectors → Google Workspace, then choose or create a folder.
        </p>
        <p>
          <b>Move your notes</b> copies them from one storage to another, in any direction. You see
          a report first; nothing is ever deleted. When a note differs on both sides, both are kept:
          the newer one in place, the other in a <code>Conflicts/</code> folder. Then Doggybrain
          switches to the new storage and rebuilds its index.
        </p>
        <Callout kind="warning" title="With Obsidian">
          <p>
            Doggybrain and Obsidian then write the same files. Doggybrain never overwrites a note
            that changed since it last read it, but let your sync finish before you edit a note an
            assistant is working on.
          </p>
        </Callout>
        <DeepDive href={`${DOCS}/content/docs/storage.md`}>Storage, step by step</DeepDive>
      </Section>

      <Section id="connectors">
        <p>
          The services your AI clients can use through Doggybrain. Use it for what your AI apps
          lack, or keep to one app: LinkedIn and WhatsApp, a real browser, paywalled articles, any
          HTTP API. Gmail, Slack or Notion are here too, when a client has no connector of its own.
        </p>
        <Figure
          shot={SHOTS.connectors}
          caption={
            <>
              <b>Connectors.</b> What each one does, whether it is set up, and what an Asks first
              assistant may do with it.
            </>
          }
        />
        <ul className={h.checks}>
          <li>
            Open a row, follow its guide, paste the credentials and <b>Test connection</b> before
            you save. They are stored on your instance and never shown again.
          </li>
          <li>
            Google, Slack, Notion and LinkedIn/WhatsApp take <b>several accounts</b> (work and
            personal); pick a default, and let each profile use only some of them.
          </li>
          <li>The switch turns a connector off for everyone; a profile can also leave one out.</li>
          <li>
            Under <b>Advanced</b>: API connections (any HTTP API as a tool, no code), custom tools
            that chain existing ones, webhooks and paywall readers.
          </li>
        </ul>
        <DeepDive href={`${DOCS}/content/docs/connectors.md`}>Connector setup, one by one</DeepDive>
      </Section>

      <Section id="profiles">
        <p>
          Connecting an AI client means choosing its <b>profile</b>: the brief an AI gets from your
          brain. A profile carries its name and role, its instructions, the apps and accounts it may
          use, the skills it sees, the folders of notes it can read and write, and one rule per
          tool. One profile serves as many clients as you like; your default profile, Chief of Staff
          unless you renamed it at set-up, is the one they start on. Every profile reads About you
          unless you turn it off; its own instructions add on top.
        </p>
        <Figure
          shot={SHOTS.profiles}
          caption={
            <>
              <b>Profiles.</b> Each one with its role, its mode and the clients that use it.
            </>
          }
        />
        <Sub id="modes">Four modes, four leash lengths</Sub>
        <p>Every profile starts from a mode, which sets every tool at once:</p>
        <ul className={h.leashes}>
          {LEASHES.map((l) => (
            <li key={l.value} className={h.leash}>
              <p className={h.leashName}>
                <b>{l.mode}</b>
                <span>{l.name}</span>
              </p>
              <p>{l.line}</p>
            </li>
          ))}
        </ul>
        <Sub id="tool-rules">Then, tool by tool</Sub>
        <Figure
          shot={SHOTS.profilePermissions}
          caption={
            <>
              <b>A profile → Permissions.</b> The mode on top; change one tool and the profile
              becomes Custom.
            </>
          }
        />
        <p>Like in Claude, each tool of a profile has one of three rules:</p>
        <dl className={h.rules}>
          <div>
            <dt>Always allow</dt>
            <dd>The tool runs when the AI calls it.</dd>
          </div>
          <div>
            <dt>Needs approval</dt>
            <dd>
              Nothing runs yet: you are asked in the AI client when it can ask you, otherwise the
              request waits in your Inbox; only what you approved runs, once.
            </dd>
          </div>
          <div>
            <dt>Blocked</dt>
            <dd>The AI does not even see the tool.</dd>
          </div>
        </dl>
        <Figure
          shot={SHOTS.profileTools}
          caption={
            <>
              <b>The tools</b>, grouped by app. Each app can be switched off for this profile.
            </>
          }
        />
        <p>
          Tools are grouped by app, then into <b>Read-only tools</b> and <b>Write tools</b>; each
          group has its own setting (Mixed, Always allow, Needs approval, Blocked) to change them
          all at once. Before you save, Doggybrain lists what the clients on this profile gain and
          lose.
        </p>
        <Sub id="profile-tabs">The other tabs</Sub>
        <ul className={h.checks}>
          <li>
            <b>Instructions</b>: include About you or not, add instructions of its own, and preview
            what the profile sends.
          </li>
          <li>
            <b>Accounts &amp; data</b>: which accounts of each app, which folders of notes it reads
            (and, for Asks first, the one it writes), which skill tags it sees; for Asks first, its
            daily budgets and how long its requests wait.
          </li>
          <li>
            <b>Clients</b>: who uses it, with <b>Move to another profile</b>.
          </li>
        </ul>
        <Callout kind="warning" title="Limits you cannot loosen">
          <p>
            A lock marks rules the mode does not allow: an Asks first profile never deletes, never
            sends without you, and writes notes only in its own folder; owner-only tools stay with
            Acts directly. A profile in use by a client cannot be deleted.
          </p>
        </Callout>
        <Cesar says={"Your leash.\nYour rules."} flip />
        <DeepDive href={`${DOCS}/docs/SECURITY.md#access-levels`}>
          Modes and permissions, in detail
        </DeepDive>
      </Section>

      <Section id="ai-clients">
        <p>
          Every app that can reach your brain, how it connects, which profile it uses and when it
          last called.
        </p>
        <Figure
          shot={SHOTS.aiClients}
          caption={
            <>
              <b>AI clients.</b> The main key, dedicated keys, and the clients that signed in.
            </>
          }
        />
        <ul className={h.checks}>
          <li>
            <b>Signed in</b> (Claude, ChatGPT, Cursor, Claude Code): they appear on their own once
            you allowed them.
          </li>
          <li>
            <b>Dedicated keys</b>: one per tool, made with <b>Connect an AI client</b>. Doggybrain
            recognises which app uses each key.
          </li>
          <li>
            <b>Open a row</b> to change its profile (the dialog lists what it gains and loses),
            rename, rotate the key, suspend, set an expiry or revoke. A revoked client is cut off at
            once; the others keep working.
          </li>
        </ul>
        <Figure
          shot={SHOTS.connectClient}
          caption={
            <>
              <b>Connect an AI client.</b> Three paths: a sign-in, a key for one tool, or an
              assistant that works without you.
            </>
          }
        />
        <Callout kind="warning" title="The main key opens the dashboard">
          <p>
            The key your instance was set up with also opens the dashboard, so a client holding it
            could undo its own profile’s limits. The page says so and offers{" "}
            <b>Give it its own connection</b>.
          </p>
        </Callout>
      </Section>

      <Section id="activity">
        <p>
          What each AI client did, in plain words, newest first: who read your profile, searched
          your notes, saved a fact, asked for your approval, and what came of it (Done, Waiting for
          you, Proposed, Refused, Failed).
        </p>
        <Figure
          shot={SHOTS.activity}
          caption={
            <>
              <b>Activity.</b> Filter by client, or show the errors only.
            </>
          }
        />
        <p>
          For the raw view with durations and statuses, <b>Settings → Health → Technical logs</b>.
        </p>
      </Section>

      <Section id="settings">
        <Figure
          shot={SHOTS.settings}
          caption={
            <>
              <b>Settings.</b> Your details, storage, your data, health and help.
            </>
          }
        />
        <ul className={h.checks}>
          <li>
            <b>General</b>: your name, time zone and language; <b>Connect a client by hand</b> (the
            address and ready-made snippets); <b>Backup, updates and diagnostics</b> (your settings
            as a <code>.env</code> file, without secret values, the update token, caches).
          </li>
          <li>
            <b>Storage</b>: where your instance keeps its data (Upstash Redis or a file), with a
            warning if it would not last.
          </li>
          <li>
            <b>Your data</b>: take your brain to go as one <code>.dbrain</code> file, bring one in,
            or keep a readable copy: see <a href="#move-your-brain">Take your brain elsewhere</a>.
          </li>
          <li>
            <b>Health</b>: your version and updates, connector health, the MCP address, recent calls
            and technical logs.
          </li>
          <li>
            <b>Documentation</b>: these docs, inside your dashboard.
          </li>
          <li>
            <b>Developer mode</b> adds Tools (every tool, with its own switch) and a Playground to
            run any tool by hand.
          </li>
        </ul>
        <Sub id="appearance">Appearance</Sub>
        <p>
          The dashboard follows your device’s light or dark mode. To choose, open the menu under
          your name at the bottom of the sidebar: <b>Light</b>, <b>Dark</b> or <b>System</b>,
          remembered in this browser. The same menu shows your version and storage, and has{" "}
          <b>Sign out</b>.
        </p>
      </Section>

      <Section id="move-your-brain">
        <p>
          Your brain is yours to take: to a new host, a new account or a fresh install, in one file
          and without a terminal. Everything lives in <b>Settings → Your data</b>.
        </p>
        <Figure
          shot={SHOTS.yourData}
          caption={
            <>
              <b>Settings → Your data.</b> Take your brain to go, or bring one in.
            </>
          }
        />
        <ol className={h.steps}>
          <li>
            <h3>Take your brain to go</h3>
            <p>
              On the instance you leave, <b>Take your brain to go</b> counts what the file will
              hold, then <b>Download my brain (.dbrain)</b> saves{" "}
              <code>doggybrain-&lt;date&gt;.dbrain</code>. In it: About you and your instructions
              (with their history), skills, memory facts, notes, profiles and their rules, custom
              tools, API connections, connector and instance settings, and the names of your AI
              clients. Notes in GitHub or Google Drive? Copy them into the file, or keep them where
              they are and the new instance reads the same repository or folder.
            </p>
          </li>
          <li>
            <h3>Secrets, if you want them</h3>
            <p>
              Tick <b>Include secrets</b> and your connector keys and tokens travel too, encrypted
              with a passphrase you type twice (at least 10 characters; a short sentence is best).
              Doggybrain never keeps it: without it, nobody can read the secrets in the file. Left
              out, you add the keys again after the move.
            </p>
          </li>
          <li>
            <h3>Bring your brain</h3>
            <p>
              On the new instance, <b>Settings → Your data → Bring your brain</b>, or right after
              the install: on the last welcome screen,{" "}
              <b>I already have a Doggybrain → Import my brain</b>. Choose the file: every part is
              checked against its checksum (a damaged or edited file is refused) and you see what is{" "}
              <b>new</b>, <b>already here</b> or <b>different here</b> before anything is written.
              For what differs, keep what is here and add what is missing (recommended), or replace
              it with the version in the file. Either way nothing is deleted and the main key stays.
              Secrets in the file: type the passphrase and click <b>Check</b>, or leave them out.
            </p>
          </li>
          <li>
            <h3>Let it run, then reconnect</h3>
            <p>
              <b>Bring my brain</b> imports in steps with a progress bar. If the page closes, choose
              the same file again: it continues where it stopped, and what is imported stays. The
              search index is rebuilt at the end. Then <b>AI clients to connect again</b> lists your
              clients: their keys stay with the old instance, so connect each one and give it the
              same profile.
            </p>
          </li>
        </ol>
        <Callout kind="warning" title="Never in the file">
          <p>
            The instance’s own keys (the main key, the admin key, the database and host
            credentials), the tokens of your AI clients, the activity log, budgets, usage counters
            and the search index. A file made by a newer Doggybrain asks you to update this instance
            first.
          </p>
        </Callout>
        <p>
          Below, <b>A readable copy</b> exports your profiles, skills and notes as Markdown files in
          a zip (they open in Obsidian) to keep anywhere; it does not carry profiles’ rules,
          connector settings or secrets, so use the <code>.dbrain</code> file to move. Moving to a
          host you run yourself? the <code>.dbrain</code> file with <b>Include secrets</b> carries
          your connector keys, encrypted with your passphrase;{" "}
          <b>Settings → General → Backup, updates and diagnostics → Export settings (.env)</b> holds
          your settings without secret values (saved secrets are write-only).
        </p>
      </Section>
    </>
  );
}
