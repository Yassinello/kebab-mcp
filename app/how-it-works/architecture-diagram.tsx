import h from "./how-it-works.module.css";

const CLIENTS = ["Claude", "ChatGPT", "Claude Code", "Codex", "Hermes", "OpenClaw"];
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

/**
 * The architecture at a glance, drawn like the rest of the site: your AI
 * clients → one MCP link each → your Doggybrain → your storage and your
 * connectors. Tall rather than wide, so it stays legible on a phone.
 */
export function ArchitectureDiagram() {
  return (
    <svg
      className={h.diagram}
      viewBox="0 0 650 800"
      role="img"
      aria-labelledby="arch-title"
      aria-describedby="arch-desc"
    >
      <title id="arch-title">How Doggybrain fits together</title>
      <desc id="arch-desc">
        Your AI clients (Claude, ChatGPT, Claude Code, Codex, Hermes, OpenClaw) each connect with
        one MCP link to your Doggybrain, which runs on your own Vercel account. It holds About you,
        your memory, your skills and your connectors, with a profile per client and an inbox for
        your approvals. It keeps your notes in your storage (its database, a GitHub repository,
        Google Drive soon) and reaches your apps through the connectors you set up.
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
        one MCP link per client
      </text>
      <text className={h.dSmall} x="342" y="270">
        sign-in, or its own key
      </text>

      <Card x={20} y={298} w={600} hgt={262} className={h.dBrain} />
      <text className={h.dTitle} x="46" y="344">
        Your Doggybrain
      </text>
      <text className={h.dSmall} x="46" y="372">
        on your Vercel account (Railway: soon)
      </text>
      {BRAIN.map((b, i) => (
        <Pill key={b} x={46 + (i % 2) * 284} y={392 + Math.floor(i / 2) * 58} w={268} label={b} />
      ))}
      <text className={h.dNote} x="46" y="538">
        A profile per client · your approvals in the Inbox
      </text>

      <Arrow x={165} y1={570} y2={630} />
      <Arrow x={475} y1={570} y2={630} />

      <Card x={20} y={636} w={290} hgt={146} />
      <text className={h.dTitle2} x="44" y="676">
        Your storage
      </text>
      <text className={h.dLine} x="44" y="710">
        Its database (Upstash)
      </text>
      <text className={h.dLine} x="44" y="738">
        A GitHub repo (Obsidian)
      </text>
      <text className={h.dLine} x="44" y="766">
        Google Drive: soon
      </text>

      <Card x={330} y={636} w={290} hgt={146} />
      <text className={h.dTitle2} x="354" y="676">
        Your connectors
      </text>
      <text className={h.dLine} x="354" y="710">
        Gmail · Slack · Notion
      </text>
      <text className={h.dLine} x="354" y="738">
        LinkedIn · WhatsApp
      </text>
      <text className={h.dLine} x="354" y="766">
        Any HTTP API, and more
      </text>
    </svg>
  );
}
