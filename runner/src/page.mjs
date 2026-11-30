// Server-rendered HTML. No JavaScript at all: every action is a form POST
// carrying the CSRF token, every value is escaped.

export function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
:root{--bg:#f7f3ea;--ink:#1d1b16;--muted:#6b665c;--line:#d9d2c3;--ok:#1f7a3a;--bad:#a12a1f;--warn:#8a5a00;--card:#fffdf8}
@media (prefers-color-scheme:dark){:root{--bg:#16150f;--ink:#efe9dc;--muted:#a49d8f;--line:#3a362c;--ok:#5fc27e;--bad:#ef7a6e;--warn:#e0b25a;--card:#1f1d16}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:880px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:0 0 12px}
.sub{color:var(--muted);margin:0 0 20px}section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:0 0 16px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}th{font-weight:600;width:38%}
.ok{color:var(--ok);font-weight:600}.bad{color:var(--bad);font-weight:600}.warn{color:var(--warn)}.muted{color:var(--muted)}
.badge{display:inline-block;font-size:12px;border:1px solid var(--warn);color:var(--warn);border-radius:999px;padding:0 8px;margin-left:6px}
form{display:inline}form.block{display:block;margin:10px 0}input[type=text],input[type=password]{width:100%;max-width:520px;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit}
button{font:inherit;padding:7px 14px;border-radius:6px;border:1px solid var(--ink);background:var(--ink);color:var(--bg);cursor:pointer;margin:4px 6px 4px 0}
button.secondary{background:transparent;color:var(--ink)}a{color:inherit}
.flash{padding:10px 12px;border-radius:8px;margin:0 0 16px;border:1px solid var(--line)}.flash.error{border-color:var(--bad)}
pre{white-space:pre-wrap;word-break:break-all;font:12px/1.45 ui-monospace,Menlo,monospace;max-height:420px;overflow:auto;margin:0}
.link{word-break:break-all;font-size:14px}
`;

function layout(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

const hidden = (csrf) => `<input type="hidden" name="csrf" value="${esc(csrf)}">`;
const post = (action, csrf, label, { secondary = false, extra = "" } = {}) =>
  `<form method="post" action="${esc(action)}">${hidden(csrf)}${extra}<button${secondary ? ' class="secondary"' : ""}>${esc(label)}</button></form>`;

export function renderLogin({ error } = {}) {
  return layout(
    "Doggybrain Runner",
    `<h1>Doggybrain Runner</h1><p class="sub">R0 prototype · sign in with the admin password</p>
${error ? `<div class="flash error">${esc(error)}</div>` : ""}
<section><form class="block" method="post" action="/login">
<label for="pw">Admin password</label><br><input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
<br><button>Sign in</button></form></section>`
  );
}

const yes = (b, y = "yes", n = "no") =>
  b ? `<span class="ok">${esc(y)}</span>` : `<span class="bad">${esc(n)}</span>`;
const when = (ms) =>
  ms ? new Date(ms).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—";

function claudeSection(v, csrf) {
  const a = v.auth;
  const login = v.login;
  let account = "—";
  if (a.loggedIn) {
    const parts = [
      a.email,
      a.orgName,
      a.subscriptionType && `plan ${a.subscriptionType}`,
      a.planTier && `tier ${a.planTier}`,
    ]
      .filter(Boolean)
      .map(esc);
    account = `${esc(a.authMethod ?? "unknown method")}${parts.length ? " · " + parts.join(" · ") : ""}`;
  }
  let flow = "";
  switch (login.phase) {
    case "idle":
    case "success":
    case "failed":
      flow =
        (login.phase === "success" ? `<p class="ok">Signed in.</p>` : "") +
        (login.phase === "failed" ? `<p class="bad">${esc(login.error)}</p>` : "") +
        post("/claude/start", csrf, a.loggedIn ? "Reconnect Claude" : "Connect Claude") +
        post("/claude/refresh", csrf, "Re-check status", { secondary: true });
      break;
    case "starting":
      flow = `<p>Starting the sign-in… <a href="/">Refresh</a> in a few seconds.</p>${post("/claude/cancel", csrf, "Cancel", { secondary: true })}`;
      break;
    case "awaiting_code":
    case "submitting":
      flow = `<ol><li>Open this link, sign in with your Claude account and authorize:<br>
<a class="link" href="${esc(login.url)}" target="_blank" rel="noopener noreferrer">${esc(login.url)}</a></li>
<li>Claude shows a code (it contains a <code>#</code>). Paste all of it here:</li></ol>
${login.error ? `<p class="bad">${esc(login.error)}</p>` : ""}
${
  login.phase === "submitting"
    ? `<p>Checking the code… <a href="/">Refresh</a>.</p>`
    : `<form class="block" method="post" action="/claude/code">${hidden(csrf)}
<input type="password" name="code" autocomplete="off" spellcheck="false" placeholder="code#state" required>
<br><button>Send the code</button></form>`
}${post("/claude/cancel", csrf, "Cancel", { secondary: true })}`;
      break;
  }
  return `<section><h2>Connect Claude</h2>
<table><tr><th>Connected</th><td>${yes(a.loggedIn)}${a.parsed ? "" : ' <span class="muted">(status unavailable)</span>'}</td></tr>
<tr><th>Account</th><td>${account}</td></tr>
<tr><th>Credentials folder</th><td><code>${esc(v.claudeConfigDir)}</code></td></tr></table>
<div style="margin-top:12px">${flow}</div></section>`;
}

function telegramSection(v, csrf) {
  const t = v.telegram;
  const ch = v.channel;
  const pendingRows = t.pending.ok
    ? t.pending.items
        .map(
          (
            p
          ) => `<tr><td><code>${esc(p.code)}</code></td><td>${esc(p.senderId)}</td><td>${esc(when(p.createdAt))}</td><td>
${post("/telegram/approve", csrf, "Approve", { extra: `<input type="hidden" name="code" value="${esc(p.code)}">` })}
${post("/telegram/deny", csrf, "Deny", { secondary: true, extra: `<input type="hidden" name="code" value="${esc(p.code)}">` })}</td></tr>`
        )
        .join("")
    : "";
  const pendingBlock = !t.pending.ok
    ? `<p class="bad">${esc(t.pending.error)}</p>`
    : t.pending.items.length === 0
      ? `<p class="muted">No pending request. With the channel running, send any message to your bot: it answers with a code, and the request shows up here (refresh).</p>`
      : `<table><tr><th>Code</th><th>Telegram user id</th><th>Received</th><th></th></tr>${pendingRows}</table>
<p class="muted">Only approve a code your own bot just sent <em>you</em>.</p>`;

  const running = ch.phase === "running" || ch.phase === "preparing";
  return `<section><h2>Telegram <span class="badge">format checked against plugin source, not yet with a live bot</span></h2>
<table><tr><th>Bot token</th><td>${t.hasToken ? `<span class="ok">saved</span>${t.botUsername ? ` · @${esc(t.botUsername)}` : ""}${t.tokenModeOk ? "" : ' <span class="bad">(file mode is not 600)</span>'}` : '<span class="bad">not set</span>'}</td></tr>
<tr><th>Channel session</th><td>${esc(ch.phase)}${ch.detail ? ` — ${esc(ch.detail)}` : ""}${ch.exitCode !== null && ch.exitCode !== undefined ? ` (exit ${esc(ch.exitCode)})` : ""}</td></tr>
<tr><th>Policy</th><td>${esc(t.policy ?? "—")}</td></tr>
<tr><th>Paired users</th><td>${t.allowFrom.length ? esc(t.allowFrom.join(", ")) : '<span class="muted">none yet</span>'}</td></tr></table>
<form class="block" method="post" action="/telegram/token">${hidden(csrf)}
<label for="tok">${t.hasToken ? "Replace the" : "Paste the"} BotFather token</label><br>
<input id="tok" type="password" name="token" autocomplete="off" spellcheck="false" placeholder="123456789:AA…" required>
<br><button>Save token</button></form>
<div>${running ? post("/telegram/stop", csrf, "Stop the channel", { secondary: true }) : post("/telegram/start", csrf, "Start the channel")}
${t.policy === "pairing" && t.allowFrom.length > 0 ? post("/telegram/policy", csrf, "Lock to allowlist", { secondary: true, extra: '<input type="hidden" name="policy" value="allowlist">' }) : ""}
${t.policy === "allowlist" ? post("/telegram/policy", csrf, "Re-open pairing", { secondary: true, extra: '<input type="hidden" name="policy" value="pairing">' }) : ""}</div>
<h2 style="margin-top:16px">Pending pairing requests</h2>${pendingBlock}</section>`;
}

export function renderMain(v) {
  const flash = v.flash
    ? `<div class="flash${v.flash.error ? " error" : ""}">${esc(v.flash.text)}</div>`
    : "";
  return layout(
    "Doggybrain Runner",
    `<h1>Doggybrain Runner</h1><p class="sub">R0 prototype · connect Claude and pair Telegram without a terminal · <a href="/">Refresh</a>
${post("/logout", v.csrf, "Sign out", { secondary: true })}</p>${flash}
<section><h2>Status</h2><table>
<tr><th>Claude connected</th><td>${yes(v.auth.loggedIn)}</td></tr>
<tr><th>Telegram configured</th><td>${yes(v.telegram.hasToken)}</td></tr>
<tr><th>Telegram paired</th><td>${yes(v.telegram.allowFrom.length > 0)}</td></tr>
<tr><th>Sign-in process</th><td>${esc(v.login.phase)}</td></tr>
<tr><th>Channel session</th><td>${esc(v.channel.phase)}${v.channel.pid ? ` (pid ${esc(v.channel.pid)})` : ""}</td></tr>
<tr><th>Claude Code</th><td>${esc(v.claudeVersion ?? "unknown")}</td></tr></table></section>
${claudeSection(v, v.csrf)}
${telegramSection(v, v.csrf)}
<section><h2>Log <span class="muted">(last ${esc(v.logs.length)} lines, secrets redacted)</span></h2><pre>${esc(v.logs.join("\n")) || "—"}</pre></section>`
  );
}
