import { VERCEL_DEPLOY_BUTTON_URL } from "../landing/deploy-url";
import h from "./how-it-works.module.css";
import { SHOTS } from "./shots";
import { Callout, Cesar, Code, DeepDive, Figure, Section, Sub, Where } from "./ui";
import { PRODUCT } from "@/core/constants/brand";

const DOCS = `${PRODUCT.repoUrl}/blob/main`;
const URL_EXAMPLE = "https://your-doggybrain.vercel.app/api/mcp";

const COSTS = [
  { what: "Doggybrain", plan: "Free and open source (AGPL-3.0)", cost: "Free" },
  { what: "Vercel", plan: "Hobby plan, for personal use", cost: "Free" },
  { what: "Upstash Redis", plan: "Free plan, created with the deploy", cost: "Free" },
  {
    what: "Upstash Vector",
    plan: "Optional, for search by meaning; Doggybrain stays under the free plan’s daily limit",
    cost: "Free",
  },
  {
    what: "Your AI apps",
    plan: "The subscriptions you already have",
    cost: "As today",
  },
  {
    what: "Some connectors",
    plan: "Unipile, Browserbase or Apify are paid services of their own",
    cost: "Only if you use them",
  },
];

const TROUBLE = [
  {
    q: "Doggybrain does not show up in Claude",
    a: (
      <>
        In Claude, open <b>Settings → Connectors</b>. If Doggybrain says <b>Connect</b>, click it
        and allow again. In a conversation, check that the connector is switched on in the tools
        menu.
      </>
    ),
  },
  {
    q: "I chose the wrong profile (Read only by mistake)",
    a: (
      <>
        Open <b>AI clients</b>, open the client and use <b>Change profile</b>: the dialog shows what
        it gains and loses. No need to reconnect it.
      </>
    ),
  },
  {
    q: "“Your dashboard needs its own key” (Docker)",
    a: (
      <>
        Docker runs in production mode, where the key AI clients use does not open the dashboard.
        Add <code>ADMIN_AUTH_TOKEN</code> (a second long random value) to the environment and
        restart, then sign in with it.
      </>
    ),
  },
  {
    q: "What I save disappears after a while",
    a: (
      <>
        Your instance has no lasting database: on Vercel without Upstash, files are wiped at every
        restart. <b>Settings → Storage</b> shows a warning in that case. Connect Upstash for Redis
        to the Vercel project (Storage tab), redeploy, then save again.
      </>
    ),
  },
  {
    q: "I lost my admin key",
    a: (
      <>
        Set <code>KEBAB_RECOVERY_RESET=1</code> in the Vercel project’s environment variables and
        redeploy, open <code>/welcome</code> to create a new key, then remove the variable and
        redeploy again. Your notes, skills and settings stay; AI clients that used the old main key
        need the new one.
      </>
    ),
  },
  {
    q: "An approval or confirmation link has expired",
    a: (
      <>
        Links and approvals last 15 minutes unless a profile sets otherwise. Ask your AI client to
        try again: a fresh request lands in the Inbox.
      </>
    ),
  },
];

export function PartSetUp() {
  return (
    <>
      <Section id="set-up">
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
        <p>Before you click, check you have:</p>
        <ul className={h.checks}>
          <li>
            <b>A GitHub account.</b> The button copies Doggybrain into a repository of yours: that
            copy is your instance’s code, and where updates land.
          </li>
          <li>
            <b>A Vercel account</b>, on the free Hobby plan. Sign up with GitHub, it saves a step.
          </li>
          <li>
            <b>A password manager</b>, or another safe place, for your admin key.
          </li>
          <li>
            <b>At least one AI client</b>: Claude, ChatGPT, Claude Code, Cursor, Codex…
          </li>
        </ul>
        <Sub id="costs">What it costs</Sub>
        <div className={h.tableWrap} tabIndex={0} role="group" aria-label="What it costs">
          <table className={h.table}>
            <caption className={h.srOnly}>What it costs</caption>
            <thead>
              <tr>
                <th scope="col">What</th>
                <th scope="col">Plan</th>
                <th scope="col">Cost</th>
              </tr>
            </thead>
            <tbody>
              {COSTS.map((c) => (
                <tr key={c.what}>
                  <th scope="row">{c.what}</th>
                  <td>{c.plan}</td>
                  <td>{c.cost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={h.small}>
          Free plans have limits set by Vercel and Upstash; one person’s brain stays well within
          them. Check their pricing pages for the current numbers.
        </p>
        <Callout kind="soon" title="Railway and the Runner">
          <p>
            An optional one-click set-up on Railway, with no repository of your own, and the Runner:
            your assistant on Telegram, working at set times (a 9:00 brief, a Monday review) under
            an Asks first profile. Until then, the{" "}
            <a href={`${DOCS}/docs/CHIEF-OF-STAFF.md`}>chief-of-staff kit</a> does it with some
            command-line work, and the <a href={`${DOCS}/docs/HOSTING.md`}>Docker image</a> runs on
            any host.
          </p>
        </Callout>
      </Section>

      <Section id="deploy">
        <ol className={h.steps}>
          <li>
            <h3>Click Deploy with Vercel</h3>
            <p>
              Vercel opens a new project page. Sign in (with GitHub is simplest) and let it connect
              to your GitHub account.
            </p>
          </li>
          <li>
            <h3>Name the repository</h3>
            <p>
              Keep <code>doggybrain</code> or pick another name. Tick <b>private</b> if you like:
              the copy is not a fork, so it can be private, and your secrets never live in it
              anyway.
            </p>
          </li>
          <li>
            <h3>Create the Upstash database</h3>
            <p>
              Vercel asks you to add <b>Upstash for Redis</b>. Accept, pick the <b>free</b> plan and
              a region near you. This database is your instance’s memory: without it, what you save
              does not last.
            </p>
          </li>
          <li>
            <h3>Deploy</h3>
            <p>
              Vercel builds and deploys, in about two minutes. When it is done, open your new
              address, something like <code>https://your-doggybrain.vercel.app</code>.
            </p>
          </li>
        </ol>
        <Callout kind="tip">
          <p>
            These screens belong to Vercel and change from time to time. If one looks different,
            look for the same choice: repository name, Upstash for Redis, free plan.
          </p>
        </Callout>
        <p>
          Prefer your own server? The same app runs from the Docker image, with a file instead of
          Upstash. See <a href={`${DOCS}/docs/HOSTING.md`}>hosting</a> and the{" "}
          <a href={`${PRODUCT.repoUrl}#option-b--self-hosted-docker-or-local-dev`}>README</a>.
        </p>
      </Section>

      <Section id="claim-your-instance">
        <p>
          Your new address opens <code>/welcome</code>, the first-run page. With Upstash attached,
          the Storage step is already ticked.
        </p>
        <ol className={h.steps}>
          <li>
            <h3>Create your admin key</h3>
            <p>
              Click <b>Create my admin key</b>. The key is shown once: copy it into your password
              manager, tick <b>I saved my admin key</b>, then <b>Continue → Connect</b>.
            </p>
          </li>
          <li>
            <h3>Name your assistant</h3>
            <p>
              Your AI clients start on one profile. Give it a name and, if you like, a role (say,
              Captain, chief of staff), then <b>Save the name</b>. Your AI clients call it that. You
              can change both later in Profiles.
            </p>
          </li>
        </ol>
        <p>
          Moving from another Doggybrain? The same page has{" "}
          <b>I already have a Doggybrain → Import my brain</b>: it opens your dashboard on{" "}
          <b>Bring your brain</b>, for the <code>.dbrain</code> file you took with you (see{" "}
          <a href="#move-your-brain">Take your brain elsewhere</a>).
        </p>
        <Figure
          shot={SHOTS.welcomeKey}
          caption={
            <>
              <b>Save your admin key.</b> It opens your dashboard; it is only shown here.
            </>
          }
        />
        <Callout kind="warning" title="Keep the admin key to yourself">
          <p>
            It opens your dashboard and approves what waits in your Inbox. Never paste it into an AI
            client: each client signs in or gets its own key, which you can revoke on its own.
          </p>
        </Callout>
        <Figure
          shot={SHOTS.welcomeConnect}
          caption={
            <>
              <b>Your Doggybrain is ready.</b> Import a brain you already have, name your assistant,
              then connect Claude from the same page.
            </>
          }
        />
      </Section>

      <Section id="connect-claude">
        <p>Works for Claude on the web, the desktop app and the mobile app.</p>
        <ol className={h.steps}>
          <li>
            <h3>Add the connector</h3>
            <p>
              Click <b>Connect Claude</b> (on the last welcome step, and on the Overview until a
              client connects). Claude opens with your address filled in: click <b>Add</b>, then{" "}
              <b>Connect</b>. By hand: in Claude,{" "}
              <b>Settings → Connectors → Add custom connector</b>, name it Doggybrain and paste your
              address followed by <code>/api/mcp</code>. Leave the advanced OAuth fields empty.
            </p>
            <Code code={URL_EXAMPLE} label="Your connector URL (replace the address with yours)" />
          </li>
          <li>
            <h3>Authorise</h3>
            <p>
              Claude sends you to a page of your own Doggybrain. If it asks, sign in with your admin
              key.
            </p>
          </li>
          <li>
            <h3>Choose its profile</h3>
            <p>
              Pick the profile Claude connects with (your main one is preselected) and <b>Allow</b>.
              You can move Claude to another profile later in AI clients.
            </p>
          </li>
        </ol>
        <Figure
          shot={SHOTS.consent}
          caption={
            <>
              <b>The sign-in page.</b> On your instance, not Claude’s: you choose the profile, then
              Allow.
            </>
          }
        />
        <Callout kind="tip" title="Optional: the Doggybrain skill">
          <p>
            claude.ai and Claude Desktop reach for your skills only when the conversation obviously
            calls for one. Add the Doggybrain skill once (Skills → Use your skills in every AI
            client, then in Claude: Settings → Capabilities → Skills → Upload) and Claude uses your
            profile, skills and rules on its own.
          </p>
        </Callout>
      </Section>

      <Section id="connect-chatgpt">
        <p>
          In ChatGPT on the web: <b>Settings → Apps &amp; Connectors</b>, turn on{" "}
          <b>Developer mode</b>, then create a connector with your Doggybrain address (the same{" "}
          <code>/api/mcp</code> URL) and OAuth sign-in. You approve it on the same page as Claude,
          and choose its profile.
        </p>
        <Callout kind="warning" title="ChatGPT’s limits">
          <p>
            Custom connectors only run in ChatGPT on the web, not in the desktop or mobile apps.
            Their write actions need a Business or Enterprise plan: on other plans, expect read-only
            use (your profile, skills and notes, no saving).
          </p>
        </Callout>
      </Section>

      <Section id="connect-other-clients">
        <p>
          Coding tools and agents connect in one of two ways: they <b>sign in</b> like Claude
          (Claude Code, Cursor), or they get <b>their own key</b> (Codex, Hermes, OpenClaw, scripts,
          any MCP client).
        </p>
        <Sub id="claude-code">Claude Code</Sub>
        <p>
          Add the server, then run <code>/mcp</code> in Claude Code to sign in the first time:
        </p>
        <Code
          code={`claude mcp add --transport http doggybrain ${URL_EXAMPLE}`}
          label="Add Doggybrain to Claude Code"
        />
        <Sub id="cursor">Cursor</Sub>
        <p>
          Use <b>Add to Cursor</b> on the welcome page, or add this to{" "}
          <code>~/.cursor/mcp.json</code>; Cursor opens the sign-in page:
        </p>
        <Code
          code={`{\n  "mcpServers": {\n    "doggybrain": { "url": "${URL_EXAMPLE}" }\n  }\n}`}
          label="Cursor mcp.json"
        />
        <Figure
          shot={SHOTS.welcomeOtherClients}
          caption={
            <>
              <b>Other AI clients</b>, on the welcome page: the command and the button come with
              your address filled in.
            </>
          }
        />
        <Sub id="with-a-key">With a key: Codex and the rest</Sub>
        <p>
          In the dashboard, <b>AI clients → Connect an AI client → A tool that needs a key</b>. Name
          it after the tool, pick its profile, <b>Create the key</b>, and copy the key: it is shown
          once.
        </p>
        <Figure
          shot={SHOTS.connectKey}
          caption={
            <>
              <b>A key for one tool</b>, with the profile you choose. Revoke it and the others keep
              working.
            </>
          }
        />
        <p>
          For Codex, put the key in an environment variable (here <code>DOGGYBRAIN_TOKEN</code>),
          then in <code>~/.codex/config.toml</code>:
        </p>
        <Code
          code={`[mcp_servers.doggybrain]\nurl = "${URL_EXAMPLE}"\nbearer_token_env_var = "DOGGYBRAIN_TOKEN"`}
          label="Codex config.toml"
        />
        <p>Any other MCP client takes the URL and the key as a header:</p>
        <Code
          code={`{\n  "mcpServers": {\n    "doggybrain": {\n      "url": "${URL_EXAMPLE}",\n      "headers": { "Authorization": "Bearer YOUR_KEY" }\n    }\n  }\n}`}
          label="Generic MCP client config with a key"
        />
        <DeepDive href={`${DOCS}/docs/CLIENTS.md`}>Every client, in detail</DeepDive>
      </Section>

      <Section id="first-prompt">
        <p>In a new conversation with Claude, say:</p>
        <Code code="Set up my Doggybrain" label="The first prompt" />
        <p>
          Claude asks a few questions (your role and projects, the hats you wear, the tasks that
          come back every week, how you like answers), drafts <b>About you</b> and saves it once you
          agree, then suggests rituals and installs the ones you accept. You can stop at any time;
          say the phrase again to pick up where you left off.
        </p>
        <ul className={h.checks}>
          <li>
            <b>Secrets never go in the chat.</b> When you want a connector, Claude gives you a link
            to its form in Connectors; fill it in, save, and say <q>done</q>.
          </li>
          <li>
            <b>Settings changes are yours to confirm.</b> Claude proposes, you confirm in your
            browser.
          </li>
          <li>
            <b>Then test the brain.</b> Open another AI client and ask{" "}
            <q>What do you know about me?</q> It reads the same About you.
          </li>
        </ul>
        <Cesar says="Sit. Stay. Remember." />
      </Section>

      <Section id="updating">
        <p>
          Your instance runs from your copy of the code, which does not change on its own.
          Doggybrain tells you when a new release is out, and can install it for you.
        </p>
        <ol className={h.steps}>
          <li>
            <h3>See if a release is out</h3>
            <p>
              <b>Settings → Health</b> shows your version and the latest one;{" "}
              <b>Check for updates</b> asks again. A daily check runs on its own.
            </p>
          </li>
          <li>
            <h3>Give it an update token, once</h3>
            <p>
              On GitHub, create a fine-grained token with <b>Contents: read and write</b> on your
              Doggybrain repository. Paste it in{" "}
              <b>Settings → General → Backup, updates and diagnostics → Updates</b>, save and test
              it.
            </p>
          </li>
          <li>
            <h3>Update now</h3>
            <p>
              Back in <b>Settings → Health</b>, <b>Update now</b> copies the new release into your
              repository as one commit, and Vercel redeploys on its own in a couple of minutes. If
              you edited a file the release also changes, nothing is written and the files are
              listed.
            </p>
          </li>
        </ol>
        <p>
          On Docker or a server, pull the new code or image and restart (<code>npm run update</code>{" "}
          in a clone). To turn the update feature off, set <code>KEBAB_DISABLE_UPDATE_API=1</code>.
        </p>
      </Section>

      <Section id="troubleshooting">
        <div className={h.faq}>
          {TROUBLE.map((t) => (
            <details key={t.q}>
              <summary>{t.q}</summary>
              <p>{t.a}</p>
            </details>
          ))}
        </div>
        <DeepDive href={`${DOCS}/docs/TROUBLESHOOTING.md`}>Every known issue and its fix</DeepDive>
        <Where>
          Stuck? Open <b>Activity</b> for the latest call, or <b>Settings → Health</b> for the
          server.
        </Where>
      </Section>
    </>
  );
}
