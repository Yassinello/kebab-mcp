/**
 * AGT-13 (personal brain spec §8, lot A) — device presets.
 *
 * A preset is the set of safe defaults for one kind of agent. The only one
 * today is the chief of staff: an agent that runs without supervision,
 * reads the owner's mail, calendar, chats and notes, prepares messages that
 * the owner approves in the browser, and keeps its own working notes.
 *
 * The preset does not hold a frozen list of tool names. It holds RULES, and
 * `materializePresetTools` turns them into names from the live registry when
 * a device is created. The device then stores that list (`tools`), so a tool
 * added to a connector later never reaches the agent without the owner
 * adding it.
 *
 * Used by the permanent injection test (AGT-09) and by the "Chief of staff"
 * button of the Devices tab (COS-01).
 */
import type { AccessLevel } from "./access-levels";
import { isVaultFolder, type DeviceBudgets, type ManagedDeviceInput } from "./devices";
import { loadConnectorManifest } from "./registry";
import { getScopeExemptConnectorIds } from "./token-scope";
import { assistClassOf, type AccessGatedTool } from "./tool-access";
import { normalizeZoneFolder } from "./vault-zones";

export interface DevicePreset {
  id: string;
  /** Name shown on the preset button. */
  title: string;
  access: AccessLevel;
  /** Connectors whose plain reads (not egress, not operator tools) are listed. */
  readConnectors: readonly string[];
  /**
   * Connectors whose sends are listed when they wait for the owner's
   * approval by themselves (`effect: "outbound"` + `approval: "own"`).
   */
  approvedSendConnectors: readonly string[];
  /** Other tools listed by name — each one must exist and never be `open` or `egress`. */
  extraTools: readonly string[];
  /** Lifetime of the approval previews of the device, in seconds. */
  approvalTtlSeconds: number;
  /** Daily ceilings (UTC day). */
  budgets: Required<DeviceBudgets>;
}

/**
 * The chief of staff (spec §7.2, §7.4):
 *   - level `assist`;
 *   - reads of Google, Slack, Notion, the vault and Unipile, plus the core
 *     connectors every device gets (profile, skills, house) — not `admin`,
 *     which holds operator tooling and is never granted implicitly (SEC-03);
 *   - Gmail, Google Chat and Slack sends — they wait for the owner's
 *     approval; the calendar writes, which the transport puts under approval
 *     for an `assist` device (lot A3);
 *   - two third-party writes that reach nobody: a Gmail draft and a new
 *     Notion page;
 *   - skill proposals (`skill_propose`) and the proposal list
 *     (`brain_proposals`): the owner decides in the Proposals tab;
 *   - no `open` tool, no `egress` tool: nothing that deletes, drives a
 *     browser, or loads a URL the model chose;
 *   - previews valid for 4 hours (an agent asks, the owner answers later);
 *   - the default `assist` ceilings.
 */
export const CHIEF_OF_STAFF_PRESET: DevicePreset = {
  id: "chief-of-staff",
  title: "Chief of staff",
  access: "assist",
  readConnectors: ["google", "slack", "notion", "vault", "unipile"],
  approvedSendConnectors: ["google", "slack"],
  extraTools: [
    "calendar_create",
    "calendar_update",
    "calendar_delete",
    "calendar_rsvp",
    "gmail_draft",
    "notion_create",
    // AGT-08: writes confined to the agent's own zone (Agents/<name>/)
    "vault_write",
    "vault_append",
    // PRP-03 (lot B): skills only through the proposal queue. The profile
    // is proposed with my_context_update (a core tool, always available),
    // and brain_proposals (a core read) is listed by the read rule.
    "skill_propose",
    // MEM-02 (lot C): facts only through the proposal queue (Memory/ is
    // never in an assist write zone). memory_recall, a core read, is
    // listed by the read rule.
    "memory_remember",
  ],
  approvalTtlSeconds: 14_400,
  budgets: { outbound: 30, proposals: 100, external: 100, egress: 200, vaultWrites: 500 },
};

/** The slice of a connector manifest the materialization reads. */
export interface PresetManifest {
  id: string;
  tools: readonly (AccessGatedTool & { name: string })[];
}

/**
 * Turn a preset's rules into tool names, from the given manifests. Throws
 * when a rule would list an `open` or `egress` tool (a tool reclassified
 * since the preset was written), or names a tool that does not exist: a
 * preset must never widen silently.
 */
export function materializePresetTools(
  preset: DevicePreset,
  manifests: readonly PresetManifest[]
): string[] {
  const names = new Set<string>();
  const known = new Map<string, AccessGatedTool>();
  const reads = new Set([...preset.readConnectors, ...getScopeExemptConnectorIds()]);
  const sends = new Set(preset.approvedSendConnectors);

  for (const manifest of manifests) {
    for (const tool of manifest.tools) {
      known.set(tool.name, tool);
      const { effect, egress } = assistClassOf(tool);
      if (reads.has(manifest.id) && effect === null && !egress && !tool.adminOnly) {
        names.add(tool.name);
      }
      if (sends.has(manifest.id) && effect === "outbound" && tool.approval === "own" && !egress) {
        names.add(tool.name);
      }
    }
  }
  for (const name of preset.extraTools) {
    const tool = known.get(name);
    if (!tool) throw new Error(`Preset "${preset.id}" lists an unknown tool: ${name}`);
    names.add(name);
  }
  for (const name of names) {
    const { effect, egress } = assistClassOf(known.get(name)!);
    if (effect === "open" || egress) {
      throw new Error(`Preset "${preset.id}" would list an open or egress tool: ${name}`);
    }
  }
  return [...names].sort();
}

/** The agent's write zone in the vault: `Agents/<name>/`. */
export function presetVaultZone(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!slug) throw new Error("Invalid name: it needs at least one letter or digit");
  return `Agents/${slug}/`;
}

/**
 * A work folder the owner chose instead of `Agents/<name>/` (an assistant
 * that already keeps its notes elsewhere, e.g. `Captain/`), normalised like
 * every zone folder. The reserved folders (rule 7) are refused where the
 * device is created.
 */
function chosenWorkFolder(folder: string): string {
  let normalized: string;
  try {
    normalized = normalizeZoneFolder(folder.trim());
  } catch (err) {
    throw new Error(`Invalid work folder: ${(err as Error).message}`, { cause: err });
  }
  if (!isVaultFolder(normalized)) throw new Error("Invalid work folder: it is too long");
  return normalized;
}

/**
 * The settings of a device created from a preset, ready for
 * `createManagedDevice`. The tool list is materialized now, from every
 * connector the preset names — set up or not, so connecting Google after
 * creating the agent does not require editing its list. `workFolder`
 * replaces the write zone `Agents/<name>/` when the owner chose one.
 */
export async function presetDeviceSettings(
  preset: DevicePreset,
  name: string,
  workFolder?: string
): Promise<ManagedDeviceInput> {
  const ids = [...new Set([...preset.readConnectors, ...preset.approvedSendConnectors])];
  for (const id of getScopeExemptConnectorIds()) if (!ids.includes(id)) ids.push(id);
  const manifests: PresetManifest[] = [];
  for (const id of ids) {
    const manifest = await loadConnectorManifest(id);
    if (manifest) manifests.push(manifest);
  }
  return {
    label: name,
    access: preset.access,
    tools: materializePresetTools(preset, manifests),
    vaultWrite: [workFolder === undefined ? presetVaultZone(name) : chosenWorkFolder(workFolder)],
    approvalTtlSeconds: preset.approvalTtlSeconds,
    budgets: { ...preset.budgets },
  };
}
