# Chief of staff review

**For:** a client whose profile is Asks first (`assist`), such as the [chief-of-staff kit](../CHIEF-OF-STAFF.md). Its own scheduler runs it (the kit: Monday at 09:30). You can also ask it to "review the week".

**What it does:** reads the last seven days of its journal (`Agents/<name>/journal/YYYY-MM-DD.md`) and its state, compares them with your profile, its rules and what it already proposed (`brain_proposals`), and turns what should last into proposals:

- **facts** (a person's role, a preference, a decision, a date) with `memory_remember`, each with the journal day as its source;
- **profile changes** with `my_context_update`;
- **rules** (you corrected it twice on the same point) with `my_context_update` on its rules profile (`cos-rules` with the preset);
- **contradictions**: the corrected fact, saying what it replaces.

At most ten proposals, then a summary of the week (at most ten lines) that the runtime sends to your phone, also appended to today's journal note in its zone.

**Changes nothing directly.** For an `assist` device every one of these calls is a proposal: you accept, edit or reject them on one screen, _Proposals_ (several facts can be accepted at once). Nothing is served to your other clients before you accept it.

**Where to check it ran:** _Proposals_ lists the new items with the device's name; _Approvals → Activity by device_ shows `Proposal · Created` events with their ids.

**Template:** [`content/skill-templates/chief-of-staff-review/SKILL.md`](../../content/skill-templates/chief-of-staff-review/SKILL.md)
