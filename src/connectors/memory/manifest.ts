import { defineTool, type ConnectorManifest } from "@/core/types";
import {
  handleMemoryForget,
  handleMemoryRecall,
  handleMemoryRemember,
  memoryForgetSchema,
  memoryRecallSchema,
  memoryRememberSchema,
} from "./tools/memory";

/**
 * Personal brain lot C (MEM-02..04) — dated, sourced facts, one note per
 * subject under `Memory/` (format: ./lib/format.ts).
 *
 * Core connector: loaded on every instance and exempt from per-token
 * connector scopes, like `context`. It uses the vault backend (KV or
 * GitHub) even when the `vault` connector is disabled, always as the
 * caller sees it (vault zones apply).
 */
export const memoryConnector: ConnectorManifest = {
  id: "memory",
  label: "Facts",
  description: "Dated, sourced facts about people, projects and you, shared by every AI client.",
  requiredEnvVars: [],
  core: true,
  tools: [
    defineTool({
      name: "memory_remember",
      title: "Remember a fact",
      description:
        "Remember one lasting fact about a person, a project or the user (a preference, a role, a decision, a date), " +
        "with where it comes from. One note per subject in Memory/, readable in Obsidian. An exact duplicate is not written. " +
        "Returns the fact id and up to 5 nearby facts on the same subject: if one is now wrong, call again with replaces=<its id>. " +
        "For a client whose profile is Asks first the fact becomes a proposal the user accepts in their dashboard.",
      schema: memoryRememberSchema,
      handler: async (args) => handleMemoryRemember(args),
      destructive: true,
      memoryWrite: true,
      effect: "memory",
      openWorld: false,
    }),
    defineTool({
      name: "memory_recall",
      title: "Recall facts",
      description:
        "Find remembered facts (Memory/): who someone is, what they prefer, what was decided. " +
        "Pass a query in plain words, and/or a subject to list its facts; without either, the most recent facts. " +
        "Each fact comes with its subject, category, source, date and id. Call it before saying you do not know.",
      schema: memoryRecallSchema,
      handler: async (args) => handleMemoryRecall(args),
      destructive: false,
      openWorld: false,
    }),
    defineTool({
      name: "memory_forget",
      title: "Forget a fact",
      description:
        "Delete one remembered fact by its id (from memory_recall). Only when the user asks to forget it; " +
        "to correct a fact, use memory_remember with replaces instead. The subject's note is kept.",
      schema: memoryForgetSchema,
      handler: async (args) => handleMemoryForget(args),
      destructive: true,
      effect: "open",
      openWorld: false,
    }),
  ],
};
