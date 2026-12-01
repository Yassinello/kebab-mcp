import type { ReactNode } from "react";
import s from "./walk.module.css";
import { Dog, House, Hydrant, Lamp, Tower } from "./art";
import WalkEngine from "./walk-engine";
import { LEASHES } from "./leashes";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { ADOPT_HREF } from "./site-links";
import { PRODUCT } from "@/core/constants/brand";

/** The repository, linked as "Read the code first". */
export const CODE_URL = PRODUCT.repoUrl;
/**
 * "Adopt him, free": the set-up guide (/how-it-works#set-up), whose first
 * step is the one-click Vercel deploy.
 */
export const ADOPT_URL = ADOPT_HREF;

/** The stops on the walk, in order (the HUD under the street). */
const STOPS = [
  { id: "meet", name: "César" },
  { id: "why", name: "Why" },
  { id: "how-it-works", name: "How it works" },
  { id: "day", name: "A day" },
  { id: "control", name: "Control" },
  { id: "adopt", name: "Adopt" },
] as const;

function Hang({
  string,
  className,
  children,
  ...data
}: {
  string: number;
  className?: string;
  children: ReactNode;
  "data-say"?: string;
  "data-live"?: string;
}) {
  return (
    <div className={className ? `${s.hang} ${className}` : s.hang} data-hang="" {...data}>
      <span className={s.string} style={{ height: string }} />
      <span className={s.ring} />
      {children}
    </div>
  );
}

/** A brain to catch in the game (also its score icon). */
function BrainIcon() {
  return (
    <svg viewBox="0 0 50 40" aria-hidden="true">
      <path
        d="M8 34a9 9 0 0 1 3-17 10 10 0 0 1 17-7 9 9 0 0 1 15 8 8 8 0 0 1-2 16z"
        fill="#FF6B2C"
        stroke="#17171C"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <path
        d="M25 12v20M17 22h6M28 26h7"
        stroke="#17171C"
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

/** One of César's three paws (the game's lives). */
function Paw() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <ellipse cx="12" cy="16" rx="6" ry="5" />
      <circle cx="5" cy="9" r="2.6" />
      <circle cx="10" cy="5" r="2.6" />
      <circle cx="15" cy="5" r="2.6" />
      <circle cx="19.5" cy="9.5" r="2.6" />
    </svg>
  );
}

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

/**
 * Before the first paint: switch to the live (horizontal) layout when motion
 * is allowed. Without JS, or with reduced motion, the page stays vertical.
 */
function liveScript(liveClass: string) {
  return `(function(){try{if(!matchMedia("(prefers-reduced-motion: reduce)").matches)document.currentScript.parentElement.classList.add(${JSON.stringify(liveClass)})}catch(e){}})()`;
}

const BAG_TABS = [
  { value: "identity", label: "Identity" },
  { value: "memory", label: "Memory" },
  { value: "skills", label: "Skills" },
  { value: "connectors", label: "Connectors" },
] as const;

/**
 * "The Walk": the Doggybrain landing. A server-rendered page that reads top
 * to bottom on its own; `WalkEngine` (client) turns it into a horizontal,
 * scroll-driven street where César walks on a leash.
 */
export function Walk({
  className,
  nonce,
  stars = null,
}: {
  className?: string | undefined;
  nonce?: string | undefined;
  /** The repository's star count for the header (shown from 100 stars). */
  stars?: number | null;
}) {
  return (
    <div className={cx(s.root, className)} data-walk="" suppressHydrationWarning>
      <script
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: liveScript(s.live ?? "") }}
      />
      {/* The header's CTA holds César's leash (data-w="hand"). */}
      <SiteHeader page="home" stars={stars} variant="overlay" />
      <WalkEngine />
      <main data-w="walk">
        <div className={s.view} data-w="view">
          <div className={s.far} data-w="far" aria-hidden="true" />
          <div className={s.world} data-w="world">
            <section
              className={cx(s.st, s.meet)}
              id="meet"
              data-name="César"
              data-say={"Hey, I'm César.\nWalk me, I'm bored."}
              aria-labelledby="meet-title"
            >
              <Tower />
              <div className={cx(s.lead, s.big)}>
                <h1 id="meet-title">Who&apos;s a good brain?</h1>
                <div className={s.pitch}>
                  <p className={s.lede}>
                    Meet{" "}
                    <span className={s.tipwrap}>
                      <button
                        type="button"
                        className={s.tip}
                        aria-expanded="false"
                        aria-controls="cesar-tip"
                        data-tip=""
                      >
                        César
                      </button>
                      <span className={s.tipbox} id="cesar-tip" role="note">
                        <span>
                          Named after Caesar, the chimp in Planet of the Apes: raised by humans, he
                          ends up smarter than all of them.
                        </span>
                        <span>Ours is a dog. He got the brains and kept the manners. For now.</span>
                      </span>
                    </span>
                    , your lead dog.
                  </p>
                  <p>Doggybrain is your personal AI cockpit.</p>
                  <p>One identity, one memory, one skills library, one set of connectors.</p>
                </div>
                <p className={s.proofs}>
                  <span>Open source</span>
                  <span>
                    <span className={s.tipwrap}>
                      <button
                        type="button"
                        className={s.tip}
                        aria-expanded="false"
                        aria-controls="clients-tip"
                        data-tip=""
                      >
                        Every AI client
                      </button>
                      <span className={s.tipbox} id="clients-tip" role="note">
                        <span>Claude, ChatGPT, Claude Code, Codex, Hermes, OpenClaw.</span>
                        <span>
                          And anything else that speaks MCP, the standard plug AI apps use.
                        </span>
                      </span>
                    </span>
                  </span>
                  <span>10-minute setup</span>
                </p>
              </div>
            </section>

            <section
              className={cx(s.st, s.resto)}
              id="why"
              data-name="Why"
              data-say={"Claude steak. Gemini pasta.\nI am starving."}
              aria-labelledby="why-title"
            >
              <div className={s.lead}>
                <h2 id="why-title">Let&apos;s try the newest AI lab restaurant.</h2>
              </div>
              <div className={s.scene}>
                <div className={s.diner}>
                  <div className={s.awning}>ClaudiPT</div>
                  <div className={s.facade}>
                    <div className={s.board}>
                      <b>House rules</b>
                      <span>We keep your memory at our table.</span>
                      <span>The recipe is secret. Even from you.</span>
                      <span>No sharing with the restaurant next door.</span>
                    </div>
                    <div className={s.door} data-w="door" />
                  </div>
                </div>
              </div>
              <div className={s.lead}>
                <p className={s.kicker}>Good food. Dangerous kitchen.</p>
                <h2>Better take your brain to go.</h2>
              </div>
              <Hang string={14}>
                <div className={cx(s.plate, s.mission)} data-w="mission">
                  <h3>Doggybrain&apos;s mission</h3>
                  <p className={s.state}>
                    The Hollywood Caesar freed the apes. This one frees your brain.
                  </p>
                  <p>Your brain deserves to stay close to you.</p>
                </div>
              </Hang>
            </section>

            <section
              className={cx(s.st, s.how)}
              id="how-it-works"
              data-name="How it works"
              data-say={"Step one: unpack.\nI will supervise."}
              aria-labelledby="how-title"
            >
              <Lamp left="3%" />
              <div className={s.lead}>
                <h2 id="how-title">How it works.</h2>
                <p className={s.sub}>
                  You got your brain back.
                  <br />
                  Now put it to work.
                </p>
              </div>
              <Hang string={8}>
                <div className={cx(s.plate, s.wide, s.xl, s.bag)} data-w="pack">
                  <h3 className={s.step}>
                    <b>1</b> Pack your brain
                  </h3>
                  <div className={s.app}>
                    <div className={s.seg} role="radiogroup" aria-label="What is in your brain">
                      {BAG_TABS.map((t, i) => (
                        <label key={t.value}>
                          <input
                            className={s.sr}
                            type="radio"
                            name="bag"
                            value={t.value}
                            defaultChecked={i === 0}
                          />
                          <span>{t.label}</span>
                        </label>
                      ))}
                    </div>
                    <div className={cx(s.panel, s.pIdentity)}>
                      <p>
                        <b>Who you are.</b> Every AI reads the same page.
                      </p>
                      <p className={s.row}>
                        <b>Name</b>
                        <span>John Doe</span>
                      </p>
                      <p className={s.row}>
                        <b>Role</b>
                        <span>Founder, 12-person SaaS</span>
                      </p>
                      <p className={s.row}>
                        <b>Right now</b>
                        <span>Raising a Series A, hiring a Head of Sales</span>
                      </p>
                      <p className={s.row}>
                        <b>Likes</b>
                        <span>Short emails. No meetings before 10</span>
                      </p>
                      <p className={s.row}>
                        <b>Tone</b>
                        <span>Direct, a little dry</span>
                      </p>
                    </div>
                    <div className={cx(s.panel, s.pMemory)}>
                      <p>
                        <b>What you know.</b> Notes every AI can read and add to.
                      </p>
                      <div className={s.notes}>
                        <p className={s.noteitem}>
                          <b>Projects</b>
                          <span>Series A: deck v3, 14 investors contacted.</span>
                        </p>
                        <p className={s.noteitem}>
                          <b>People</b>
                          <span>Sarah, investor: I owe her a benchmark.</span>
                        </p>
                        <p className={s.noteitem}>
                          <b>To-do today</b>
                          <span>Three open. One overdue since Friday.</span>
                        </p>
                      </div>
                    </div>
                    <div className={cx(s.panel, s.pSkills)}>
                      <p>
                        <b>How you work.</b> Teach it once, every AI does it your way.
                      </p>
                      <p className={s.row}>
                        <b>Morning brief</b>
                        <span>Your day, from your calendar, mail and notes.</span>
                      </p>
                      <p className={s.row}>
                        <b>Weekly review</b>
                        <span>What you did, what you promised, what is next.</span>
                      </p>
                      <p className={s.row}>
                        <b>Summarize article</b>
                        <span>A tight summary of any link.</span>
                      </p>
                    </div>
                    <div className={cx(s.panel, s.pConnectors)}>
                      <p>
                        <b>What he can reach.</b> Your tools, connected once, usable from any AI.
                      </p>
                      <p className={s.facts}>
                        {["Notion", "Slack", "LinkedIn", "Obsidian", "WhatsApp", "The web"].map(
                          (c) => (
                            <span key={c} className={s.chip}>
                              {c}
                            </span>
                          )
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              </Hang>
              <Hang string={40}>
                <div className={cx(s.plate, s.wide)} data-w="plug">
                  <h3 className={s.step}>
                    <b>2</b> Plug it into every AI client
                  </h3>
                  <p>
                    One link per AI client. It is the standard plug AI apps use, so nothing to
                    install. Each link gets its own leash.
                  </p>
                  <p className={s.facts}>
                    <span className={s.chip}>Claude</span>
                    <span className={s.chip}>
                      ChatGPT <small>web only</small>
                    </span>
                    <span className={s.chip}>Claude Code</span>
                    <span className={s.chip}>Codex</span>
                    <span className={s.chip}>Hermes</span>
                    <span className={s.chip}>OpenClaw</span>
                  </p>
                </div>
              </Hang>
            </section>

            <section
              className={cx(s.st, s.day)}
              id="day"
              data-name="A day"
              data-say="Watch me work."
              aria-labelledby="day-title"
            >
              <Lamp left="2%" />
              <div className={s.lead}>
                <h2 id="day-title">Your lead dog, on a typical day.</h2>
                <p className={s.sub}>A chief of staff you can reach from whichever AI is open.</p>
              </div>
              <Hang string={16} data-say={"Shortlist found.\nAna first. Obviously."} data-live="1">
                <div className={s.plate}>
                  <p className={s.when}>
                    <b>9:00</b>
                    <span>Claude</span>
                  </p>
                  <h3 className={s.q}>Book the three candidates we shortlisted.</h3>
                  <ul className={s.todo} aria-live="polite">
                    <li>Invite drafted: Ana, Thu 10:00</li>
                    <li>Invite drafted: Malik, Thu 14:00</li>
                    <li>Invite drafted: Chloé, Fri 9:30</li>
                  </ul>
                  <p className={s.oks} data-w="bookOk" hidden>
                    <button className={s.btn} type="button" data-book="1">
                      OK, send them
                    </button>
                    <button className={cx(s.btn, s.ghost)} type="button" data-book="0">
                      Not now
                    </button>
                  </p>
                  <p data-w="bookD" aria-live="polite" tabIndex={-1}>
                    He finds the shortlist in your notes and waits for your OK.
                  </p>
                </div>
              </Hang>
              <Hang string={70} data-say={"I did not send it.\nI am not an animal."}>
                <div className={s.plate}>
                  <p className={s.when}>
                    <b>10:45</b>
                    <span>ChatGPT</span>
                  </p>
                  <h3 className={s.q}>
                    Call with Sarah at 11? The benchmark you promised her is ready.
                  </h3>
                  <p>
                    He flagged it in your morning brief, draft attached. Sending it is still your
                    call.
                  </p>
                </div>
              </Hang>
              <Hang string={40} data-say={"Five drafts.\nNone of them says circling back."}>
                <div className={s.plate}>
                  <p className={s.when}>
                    <b>15:00</b>
                    <span>Claude</span>
                  </p>
                  <h3 className={s.q}>Reply to the five warm leads on LinkedIn.</h3>
                  <p>Five drafts in your voice, lined up. Nothing leaves without you.</p>
                </div>
              </Hang>
              <Hang
                string={90}
                data-say={"Four promises. Three kept.\nI am not judging. I am logging."}
              >
                <div className={s.plate}>
                  <p className={s.when}>
                    <b>18:00</b>
                    <span>Any of them</span>
                  </p>
                  <h3 className={s.q}>What did I promise today?</h3>
                  <p>Every commitment you made, kept or not.</p>
                </div>
              </Hang>
            </section>

            <section
              className={cx(s.st, s.leash)}
              id="control"
              data-name="Control"
              data-say={"Your leash. Your rules.\nI have opinions, but fine."}
              aria-labelledby="control-title"
            >
              <Hydrant />
              <div className={s.lead}>
                <h2 id="control-title">You hold the leash.</h2>
                <p className={s.sub}>
                  Some days he asks before every move.
                  <br />
                  Some days he runs ahead.
                  <br />
                  You set it, for each AI.
                </p>
              </div>
              <Hang string={40}>
                <div className={cx(s.plate, s.wide, s.caps)}>
                  <div className={cx(s.seg, s.leashes)} role="radiogroup" aria-label="Leash length">
                    {LEASHES.map((l) => (
                      <label key={l.value}>
                        <input
                          className={s.sr}
                          type="radio"
                          name="leash"
                          value={l.value}
                          defaultChecked={l.value === "retriever"}
                        />
                        <span>
                          {l.name}
                          <small>{l.mode}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className={s.cap}>Read your identity, memory and skills</p>
                  <p className={cx(s.cap, s.ask, s.offWatchdog)}>
                    Save notes and facts
                    <span className={s.capNote}>asks you first</span>
                    <span className={s.capOff}>
                      <span className={s.sr}> (not on this leash)</span>
                    </span>
                  </p>
                  <p className={cx(s.cap, s.ask, s.offRetriever, s.offWatchdog)}>
                    Use every tool you connected
                    <span className={s.capNote}>asks you first</span>
                    <span className={s.capOff}>
                      <span className={s.sr}> (not on this leash)</span>
                    </span>
                  </p>
                  {LEASHES.map((l) => (
                    <p key={l.value} className={cx(s.modeLine, s[l.lineClass])}>
                      <b>{l.mode}.</b> {l.line}
                    </p>
                  ))}
                  <p className={s.perai}>
                    One leash per AI: Claude on Lead dog, ChatGPT on Retriever, your Telegram bot on
                    Short leash.
                  </p>
                </div>
              </Hang>
            </section>

            <section
              className={cx(s.st, s.home)}
              id="adopt"
              data-name="Adopt"
              data-say={"Take me home.\nI am house-trained. Mostly."}
              aria-label="Adopt César"
            >
              <House />
              <Hang string={54}>
                <a className={s.bigTag} href={ADOPT_URL} data-beg="">
                  Adopt him, free
                </a>
              </Hang>
              <div className={cx(s.lead, s.big)}>
                <p className={s.facts}>
                  <span className={s.chip}>10-minute setup, no code</span>
                  <span className={s.chip}>On your own account</span>
                  <span className={s.chip}>Open source, AGPL-3.0</span>
                </p>
                <p className={s.sub}>
                  <a href={CODE_URL}>Read the code first</a>. He will wait.
                </p>
              </div>
            </section>
          </div>
          <div className={s.ground} data-w="ground" />
          <div className={s.dog} data-w="dog" aria-hidden="true">
            <div className={s.say} data-w="say" />
            <div className={s.flip} data-w="flip">
              <Dog />
            </div>
          </div>
          <nav className={s.hud} data-w="hud" aria-label="Stops on the walk">
            {STOPS.map((stop, i) => (
              <button key={stop.id} type="button" data-stop={i} aria-current={i === 0}>
                {stop.name}
              </button>
            ))}
            <button type="button" className={s.play} data-w="play">
              <span className={s.playLabel}>
                Play<span className={s.playLong}> with César</span>
              </span>
              <span className={s.quitLabel}>Quit</span>
            </button>
          </nav>
          {/* Play with César: 45 seconds, three paws, five speeds (walk-engine.tsx). */}
          <div
            className={s.game}
            data-w="game"
            role="region"
            aria-label="Play with César"
            tabIndex={-1}
            hidden
          >
            <div className={s.ghud}>
              <button className={cx(s.btn, s.ghost, s.gquit)} type="button" data-w="gquit">
                Quit
              </button>
              <p className={s.gstat}>
                <span className={s.gbrains}>
                  <BrainIcon />
                  <b data-w="gscore">0</b>
                  <span className={s.sr}> brains saved</span>
                </span>
                <span className={s.gpaws} data-w="gpaws" role="img" aria-label="Paws left: 3">
                  {[0, 1, 2].map((i) => (
                    <span key={i}>
                      <Paw />
                    </span>
                  ))}
                </span>
              </p>
              <p className={s.gtime} data-w="gtime" />
            </div>
            <div className={s.gend} data-w="gend" hidden>
              <h2 data-w="gh" tabIndex={-1} />
              <p data-w="gp" />
              <p className={s.oks}>
                <button className={s.btn} type="button" data-w="again">
                  Play again
                </button>
                <a className={cx(s.btn, s.ghost)} href={ADOPT_URL}>
                  Adopt him, free
                </a>
                <button className={cx(s.btn, s.ghost)} type="button" data-w="quit">
                  Back to the walk
                </button>
              </p>
            </div>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
