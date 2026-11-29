---
name: remember
description: >-
  Use when the user says "remember this", "note that", "don't forget", "keep in mind",
  or shares a lasting fact, preference, decision or idea they want available in future
  conversations. Saves a lasting fact with memory_remember (dated and sourced), a change
  to how they want to be described to their profile, and everything else to a note,
  then confirms where it went.
metadata:
  title: Remember
  summary: "Keeps facts, ideas and decisions you mention, so every AI client you connect can use them later."
  example: "Remember that I prefer short answers"
  icon: "🧠"
  tags: [rituals]
---

# Remember

Save something the user wants kept, so every AI client connected to Kebab House can use it later.

## Steps

1. **Pin down what to keep.** Restate it as one short, self-contained sentence (who, what, when). If it is ambiguous, or touches sensitive data (health, money, other people's private details), ask before saving.
2. **Pick the destination.**
   - **Fact**: a lasting fact about a person, a project or the user (a preference, a role, a decision, a date, who works where). Call `memory_recall` with that subject first, then `memory_remember` with the subject, the fact, a one-word category and the source (for example "the user said so in this conversation"). If a fact it returns now contradicts the new one, pass its id as `replaces`. An exact duplicate is not saved twice: say it was already known.
   - **Profile**: only when the user asks to change how they are described to every AI client (who they are, how they like answers). Call `my_context` first, then `my_context_update` with `mode: "append"` and a single bullet. Use `mode: "replace"` only when the user explicitly asks to rewrite the profile, and show the new text before applying it.
   - **Note**: everything else (an idea, a draft, a link, meeting notes). If a note on that topic exists (`vault_search`), add to it with `vault_append`. Otherwise append a bullet to today's inbox note `Inbox/YYYY-MM-DD.md` with `vault_append`, creating it with `vault_write` if it does not exist yet. Follow any folder conventions found in `my_context`.
3. **Confirm in one line** what was saved and where, e.g. "Remembered (Maria Dupont)", "Added to your profile" or "Added to Inbox/2026-03-14.md". When the fact became a proposal, say the user can accept it in the Proposals tab of their dashboard.

## If a tool is missing

- No `memory_remember`: save the fact as a note instead and say so.
- No `my_context_update`: save it as a note instead and say so.
- No vault tools: use `memory_remember` for a fact; otherwise say it could not be saved and give the user the sentence to keep.
- Nothing can save: say so plainly. Never claim something was saved when it was not.
