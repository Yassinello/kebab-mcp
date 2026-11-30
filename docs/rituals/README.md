# Rituals

Rituals are ready-made skills for the things that come back every day or every week. Kebab House ships eight templates (six for you, two for a client whose profile is Asks first); your own skills stay private, these are only starting points.

| Ritual                                            | Say…                                        | Uses                                                       | Saves to               |
| ------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- | ---------------------- |
| [Remember](remember.md)                           | “remember that…”, “note that…”              | facts, profile, vault                                      | `Memory/` or `Inbox/`  |
| [Morning brief](morning-brief.md)                 | “morning brief”, “what's on today?”         | profile, calendar, mail, vault                             | `Journal/` (optional)  |
| [Meeting prep](meeting-prep.md)                   | “prep my meeting with…”                     | profile, calendar, mail, vault                             | `Meetings/` (optional) |
| [Weekly review](weekly-review.md)                 | “weekly review”, “what did I do this week?” | weekly recap, profile, vault                               | `Reviews/`             |
| [Read later](read-later.md)                       | “read later” + a link                       | profile, `save_article`, vault                             | `Reading/`             |
| [Handoff](handoff.md)                             | “hand this off”, “pick up where I left off” | vault                                                      | `Handoffs/`            |
| [Chief of staff brief](chief-of-staff-brief.md)   | run by the assistant's schedule, 9:00 daily | profile, calendar, mail, `vault_due`, its state, proposals | nothing (a message)    |
| [Chief of staff review](chief-of-staff-review.md) | run by the assistant's schedule, Monday     | its journal, profile, facts                                | proposals only         |

## Install

- **From your AI client**: say “Set up my Kebab House”; step 3 suggests the rituals that fit your week. Or ask for one directly (`skill_template_install { name: "morning-brief" }`).
- **From the dashboard**: _Skills → Templates → Install_.
- **Browse them**: the `skills_gallery` tool shows installed skills and templates, with an _Install_ button in clients that render cards.

Once installed, a ritual is a normal skill: edit it in the dashboard to fit how you work (folders, tone, sources). Reinstalling a template over an edited skill replaces its text with the template's; your version stays in the skill's history, one click away from a rollback.

Every ritual degrades gracefully: when a tool is missing (no calendar in this client, no vault), it says what it skipped instead of inventing.

To make rituals trigger on their own in claude.ai, Claude Desktop and ChatGPT, upload the master relay skill once — see [Connect your clients](../CLIENTS.md#skills-in-clients-that-ignore-server-instructions).

## Make it a habit

A ritual only helps if you run it. Kebab House never starts a conversation on its own, so the trigger is yours:

- **Keep the phrase short and the same.** “morning brief”, “weekly review”, “hand this off”. Pin it where you start your day: a note, a text snippet, your client's saved prompts if it has them.
- **Tie it to a moment you already have.** The first coffee for the morning brief, Friday afternoon for the weekly review, closing your laptop for a handoff.
- **Let your client schedule it, if it can.** Some AI clients offer scheduled or recurring tasks; if yours does, create one with the ritual's phrase (for example “morning brief” on weekday mornings). Kebab House only answers the call: the schedule lives in your client.
- **Or give it to an assistant that runs on a schedule.** The two chief-of-staff rituals are written for an agent that runs without you watching (the [chief-of-staff kit](../CHIEF-OF-STAFF.md)): its own scheduler starts them, Kebab House still only answers.
- **Start with one.** Install one ritual, use it for a week, then adjust its text in _Skills_ to fit how you work before adding the next.

## Facts: `Memory/`

Lasting facts (who someone is, what they prefer, what was decided, a date) are kept with `memory_remember`, one note per subject under `Memory/<subject>.md`, in a format Obsidian and Basic Memory read as is:

```markdown
## Observations

- [preference] Prefers meetings in the morning #agenda (source: Telegram, 2026-11-29)
```

Every fact is dated and sourced. Any client finds it again with `memory_recall`; the dashboard's _Memory_ page lists the subjects and their number of facts. A client whose profile is Asks first (`assist`) never writes `Memory/` itself: its `memory_remember` becomes a proposal you accept in _Proposals_, where several new facts can be accepted at once. `memory_forget` deletes one fact, for clients with full access only.

## Agent working memory

An agent that runs without you (a chief of staff, see the `assist` level) keeps its own working notes in its vault zone, `Agents/<name>/`, which is the only folder it can write. No extra tool: it uses `vault_read`, `vault_write` and `vault_append` there. The convention:

| Note                                  | What goes in it                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Agents/<name>/state.md`              | What it is in the middle of: open threads, what it waits for, what it promised to do next. Short, rewritten as things change; read first at every start. |
| `Agents/<name>/journal/YYYY-MM-DD.md` | One note per day (UTC), appended to: what it did, what it proposed, what it sent for approval. Never rewritten; the weekly review reads the last seven.  |
| `Agents/<name>/inbox.md`              | What reached it and is not handled yet (a forwarded mail, a request from you). Items leave the inbox once they are in `state.md`, done, or dropped.      |

What it learns that should outlive the task (a preference, a person's role, a decision) is not working memory: it goes to `memory_remember`, which turns it into a proposal for you. Other agents and your other clients do not see `Agents/` in their searches and listings; they can still open a note there by its path, and its content is then marked as written by an agent.
