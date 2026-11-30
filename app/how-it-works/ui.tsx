import type { ReactNode } from "react";
import { Dog } from "../landing/art";
import CopyButton from "./copy-button";
import h from "./how-it-works.module.css";
import type { SectionId } from "./sections";
import { SECTIONS } from "./sections";
import type { Shot } from "./shots";

/** The link icon shown next to a heading on hover and focus. */
function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className={h.linkIcon}>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
    </svg>
  );
}

/** A section of the guide: its group as a kicker, a heading that links to itself. */
export function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  const s = SECTIONS.find((x) => x.id === id);
  const label = s?.label ?? id;
  return (
    <section id={id} className={h.section} aria-labelledby={`${id}-title`}>
      <p className={h.kicker}>{s?.group}</p>
      <h2 id={`${id}-title`}>
        <a href={`#${id}`} className={h.anchor}>
          {label}
          <LinkIcon />
        </a>
      </h2>
      {children}
    </section>
  );
}

/** A sub-heading with its own anchor (`#<id>`). */
export function Sub({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 id={id} className={h.sub}>
      <a href={`#${id}`} className={h.anchor}>
        {children}
        <LinkIcon />
      </a>
    </h3>
  );
}

/** A screenshot in an ink frame, lazy-loaded, with optional numbered pins. */
export function Figure({ shot, caption }: { shot: Shot; caption: ReactNode }) {
  const notes = shot.notes ?? [];
  const narrow = shot.width < 1600;
  return (
    <figure className={narrow ? `${h.shot} ${h.shotNarrow}` : h.shot}>
      <div className={h.shotFrame}>
        <img
          src={shot.src}
          alt={shot.alt}
          width={shot.width}
          height={shot.height}
          loading="lazy"
          decoding="async"
        />
        {notes.map((n, i) => (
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
      <figcaption>
        {caption}
        {notes.length > 0 && (
          <ol className={h.notes}>
            {notes.map((n) => (
              <li key={n.text}>{n.text}</li>
            ))}
          </ol>
        )}
      </figcaption>
    </figure>
  );
}

/** A command, a URL or a config snippet, with a Copy button. */
export function Code({ code, label }: { code: string; label: string }) {
  return (
    <div className={h.code}>
      <pre tabIndex={0} aria-label={label}>
        <code>{code}</code>
      </pre>
      <CopyButton text={code} label={`Copy: ${label}`} />
    </div>
  );
}

const CALLOUT_TITLE = { tip: "Tip", warning: "Careful", soon: "Coming soon" } as const;

/** A tip, a warning, or a "coming soon" box. */
export function Callout({
  kind,
  title,
  children,
}: {
  kind: keyof typeof CALLOUT_TITLE;
  title?: string;
  children: ReactNode;
}) {
  const cls = kind === "tip" ? h.tip : kind === "warning" ? h.warning : h.soon;
  return (
    <div className={`${h.callout} ${cls}`} role="note">
      <p className={h.calloutTag}>{CALLOUT_TITLE[kind]}</p>
      {title && <p className={h.calloutTitle}>{title}</p>}
      <div className={h.calloutBody}>{children}</div>
    </div>
  );
}

/** César, small, with a line to say. Decoration: hidden from assistive tech. */
export function Cesar({ says, flip = false }: { says: string; flip?: boolean }) {
  return (
    <div className={flip ? `${h.cesar} ${h.cesarFlip}` : h.cesar} aria-hidden="true">
      <span className={h.bubble}>{says}</span>
      <span className={h.dogBox}>
        <Dog />
      </span>
    </div>
  );
}

/** "Read more" link to a deeper document. */
export function DeepDive({ href, children }: { href: string; children: ReactNode }) {
  return (
    <p className={h.deep}>
      <a href={href}>{children}</a>
    </p>
  );
}

/** "In the dashboard: Settings → Health". A path through the UI, in one line. */
export function Where({ children }: { children: ReactNode }) {
  return (
    <p className={h.where}>
      <span>Where</span> {children}
    </p>
  );
}
