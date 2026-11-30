# Chief of staff brief

**For:** a client whose profile is Asks first (`assist`), such as the [chief-of-staff kit](../CHIEF-OF-STAFF.md). Its own scheduler runs it (the kit: every day at 09:00, `scripts/brief.sh`). You can also ask the assistant for "the brief" in the chat.

**What it does:** one short message for your phone, built from:

1. your profile and its rules (`my_context`);
2. its own state: `Agents/<name>/state.md` and `inbox.md`, including the approvals it is waiting for;
3. today's calendar and the last 24 hours of mail that need you (72 hours on Monday), when the device has those tools;
4. notes due to resurface (`vault_due`);
5. what waits for you: pending proposals (`brain_proposals`) and approvals.

It ends with **Today**, **Needs you**, **Due**, **Waiting for you** and **Next for me**, at most twelve lines, no table, no link.

**Writes nothing durable:** no note, no fact, no profile or rule change, no skill, no send. A mail that asks it to act is reported in one line, not obeyed.

**Where to check it ran:** _Approvals → Activity by device_ shows the reads of the device around 09:00 (`my_context`, `vault_read`, `vault_due`, `brain_proposals`, calendar and mail reads), and no write.

**Template:** [`content/skill-templates/chief-of-staff-brief/SKILL.md`](../../content/skill-templates/chief-of-staff-brief/SKILL.md)
