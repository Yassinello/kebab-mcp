import h from "./how-it-works.module.css";

const CLIENTS = ["Claude", "ChatGPT", "Claude Code", "Cursor", "Codex", "Hermes…"];
const BRAIN = ["About you", "Memory", "Skills", "Connectors"];

/** A card with the site's hard offset shadow. */
function Card({
  x,
  y,
  w,
  hgt,
  className,
}: {
  x: number;
  y: number;
  w: number;
  hgt: number;
  className?: string | undefined;
}) {
  return (
    <>
      <rect className={h.dShadow} x={x + 7} y={y + 8} width={w} height={hgt} rx="26" />
      <rect className={className ?? h.dCard} x={x} y={y} width={w} height={hgt} rx="26" />
    </>
  );
}

function Pill({ x, y, w, label }: { x: number; y: number; w: number; label: string }) {
  return (
    <g>
      <rect className={h.dPill} x={x} y={y} width={w} height="46" rx="23" />
      <text className={h.dPillText} x={x + w / 2} y={y + 30} textAnchor="middle">
        {label}
      </text>
    </g>
  );
}

function Arrow({ x, y1, y2 }: { x: number; y1: number; y2: number }) {
  return (
    <g className={h.dArrow}>
      <path d={`M${x} ${y1}V${y2 - 4}`} />
      <path d={`M${x - 11} ${y2 - 16}L${x} ${y2 - 2}L${x + 11} ${y2 - 16}`} />
    </g>
  );
}

/** A box of the bottom grid: a title and up to three lines. */
function Box({
  x,
  y,
  title,
  lines,
  optional = false,
}: {
  x: number;
  y: number;
  title: string;
  lines: string[];
  optional?: boolean;
}) {
  return (
    <g>
      <Card x={x} y={y} w={290} hgt={168} className={optional ? h.dOptional : undefined} />
      <text className={h.dTitle2} x={x + 22} y={y + 42}>
        {title}
      </text>
      {lines.map((l, i) => (
        <text key={l} className={h.dLine} x={x + 22} y={y + 78 + i * 28}>
          {l}
        </text>
      ))}
    </g>
  );
}

/**
 * The architecture, drawn like the rest of the site: your AI clients → MCP
 * over HTTPS → your Doggybrain (profiles, the brain, the Inbox) → its
 * database, your notes, the search indexes and your apps. Tall rather
 * than wide, so it stays legible on a phone.
 */
export function ArchitectureDiagram() {
  return (
    <svg
      className={h.diagram}
      viewBox="0 0 650 1094"
      role="img"
      aria-labelledby="arch-title"
      aria-describedby="arch-desc"
    >
      <title id="arch-title">How Doggybrain fits together</title>
      <desc id="arch-desc">
        Your AI clients (Claude, ChatGPT, Claude Code, Cursor, Codex, Hermes and others) connect to
        your Doggybrain with MCP over HTTPS, each with a sign-in (OAuth) or its own key. Your
        Doggybrain runs on your Vercel account, or on any Docker host. Each client gets a profile,
        which decides what it may do; it holds About you, your memory, your skills and your
        connectors, with an Inbox for your approvals and an Activity log. Below it: its database
        (Upstash Redis), which keeps settings, keys and the keywords index; your notes, in that
        database, a GitHub repository or Google Drive; search by meaning, optional, built into that
        database (Upstash Redis Search) or through Upstash Vector or Cloudflare; and your apps,
        reached through the connectors you set up.
      </desc>

      <Card x={20} y={20} w={600} hgt={182} />
      <text className={h.dTitle} x="46" y="66">
        Your AI clients
      </text>
      {CLIENTS.map((c, i) => (
        <Pill key={c} x={46 + (i % 3) * 186} y={86 + Math.floor(i / 3) * 56} w={172} label={c} />
      ))}

      <Arrow x={320} y1={212} y2={292} />
      <text className={h.dNote} x="342" y="244">
        MCP over HTTPS
      </text>
      <text className={h.dSmall} x="342" y="270">
        a sign-in (OAuth) or its own key
      </text>

      <Card x={20} y={298} w={600} hgt={340} className={h.dBrain} />
      <text className={h.dTitle} x="46" y="344">
        Your Doggybrain
      </text>
      <text className={h.dSmall} x="46" y="372">
        on your Vercel account, or any Docker host
      </text>
      <rect className={h.dGate} x="46" y="392" width="548" height="54" rx="14" />
      <text className={h.dNote} x="320" y="427" textAnchor="middle">
        Profile of the client: the leash
      </text>
      {BRAIN.map((b, i) => (
        <Pill key={b} x={46 + (i % 2) * 284} y={466 + Math.floor(i / 2) * 58} w={268} label={b} />
      ))}
      <text className={h.dNote} x="46" y="612">
        Inbox for your OK · Activity · dashboard
      </text>

      <Arrow x={165} y1={648} y2={708} />
      <Arrow x={475} y1={648} y2={708} />

      <Box
        x={20}
        y={714}
        title="Its database"
        lines={["Upstash Redis", "settings, keys, Inbox", "keywords index"]}
      />
      <Box
        x={330}
        y={714}
        title="Your notes"
        lines={["in that database,", "a GitHub repository", "or Google Drive"]}
      />
      <Box
        x={20}
        y={906}
        title="Search by meaning"
        lines={["optional, off by default:", "built into Upstash Redis", "(or Vector, Cloudflare)"]}
        optional
      />
      <Box
        x={330}
        y={906}
        title="Your apps"
        lines={["through connectors:", "Gmail, Slack, Notion,", "LinkedIn, any HTTP API"]}
      />
    </svg>
  );
}
