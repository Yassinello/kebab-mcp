/**
 * @vitest-environment jsdom
 */
/**
 * UX audit 2026-11 (U13) — one glossary for access levels, effects and
 * budgets (app/components/glossary.ts), read by the Devices summary, the
 * chief-of-staff flow and the Connectors legend.
 */
import "../components/setup";
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ACCESS_LEVEL_LABELS, ACCESS_LEVEL_SUBTITLES, ACCESS_LEVELS } from "@/core/access-levels";
import {
  ACCESS_LEVELS_GLOSSARY,
  ASSISTANT_CAPABILITY_GLOSSARY,
  BUDGETS_GLOSSARY,
  EFFECTS_GLOSSARY,
  HEALTH_REASON_GLOSSARY,
  budgetLabel,
  connectorStatusText,
} from "../../app/components/glossary";
import { DeviceAgentSummary } from "../../app/config/tabs/device-agent-summary";
import { BUDGET_KINDS } from "@/core/budgets";

describe("glossary", () => {
  it("names the levels like the rest of the product, with one line each", () => {
    for (const l of ACCESS_LEVELS) {
      expect(ACCESS_LEVELS_GLOSSARY[l].label).toBe(ACCESS_LEVEL_LABELS[l]);
      // Profiles v3: the one line is the mode's subtitle (spec §1.3).
      expect(ACCESS_LEVELS_GLOSSARY[l].description).toBe(ACCESS_LEVEL_SUBTITLES[l]);
    }
    expect(ACCESS_LEVELS_GLOSSARY.assist.label).toBe("Asks first");
    expect(ACCESS_LEVELS_GLOSSARY.full.label).toBe("Acts directly");
    expect(ACCESS_LEVELS_GLOSSARY.memory.label).toBe("Notes only");
    expect(ACCESS_LEVELS_GLOSSARY.read.label).toBe("Read only");
  });

  it("names the effects in the owner's words", () => {
    expect(EFFECTS_GLOSSARY.outbound.label).toBe("Sends or invites");
    expect(EFFECTS_GLOSSARY.external.label).toBe("Changes in your apps");
    expect(EFFECTS_GLOSSARY.egress.label).toBe("Web & paid calls");
    for (const e of Object.values(EFFECTS_GLOSSARY)) expect(e.description).toMatch(/\.$/);
  });

  it("covers every budget kind, with the effect's name where there is one", () => {
    for (const k of BUDGET_KINDS) expect(BUDGETS_GLOSSARY[k]).toBeDefined();
    expect(budgetLabel("outbound")).toBe(EFFECTS_GLOSSARY.outbound.label);
    expect(budgetLabel("external")).toBe(EFFECTS_GLOSSARY.external.label);
    expect(budgetLabel("egress")).toBe(EFFECTS_GLOSSARY.egress.label);
    expect(budgetLabel("unknown-kind")).toBe("unknown-kind");
  });

  it("has the three assistant capabilities of the Connectors legend", () => {
    expect(ASSISTANT_CAPABILITY_GLOSSARY.read.label).toBe("Read only");
    expect(ASSISTANT_CAPABILITY_GLOSSARY.approval.label).toBe("Writes need your approval");
    expect(ASSISTANT_CAPABILITY_GLOSSARY.none.label).toBe("Not available to assistants");
  });

  it("says one status per connector, with its reason", () => {
    expect(connectorStatusText({ state: "ok" })).toEqual({ tone: "ok", label: "Active" });
    expect(connectorStatusText({ state: "degraded", reason: "token_rejected" })).toEqual({
      tone: "bad",
      label: `Not working · ${HEALTH_REASON_GLOSSARY.token_rejected}`,
    });
    expect(connectorStatusText({ state: "degraded" }).label).toBe("Not working · check failed");
    expect(connectorStatusText({ state: "setup" }).label).toBe("Needs setup");
    expect(connectorStatusText({ state: "off" }).label).toBe("Off");
  });
});

describe("<DeviceAgentSummary /> reads the glossary", () => {
  it("level with its description, budgets in the glossary's words", () => {
    render(
      <DeviceAgentSummary
        row={{
          access: "assist",
          tools: ["a", "b"],
          vaultWrite: ["Agents/cos/"],
          vaultRead: null,
          expiresAt: null,
          lastSeenAt: null,
          activity: {
            lastCallAt: null,
            budget: [
              { kind: "outbound", used: 1, limit: 30 },
              { kind: "external", used: 0, limit: 100 },
              { kind: "egress", used: 2, limit: 200 },
            ],
          },
        }}
      />
    );
    const panel = screen.getByTestId("device-agent-summary");
    expect(within(panel).getByText("Asks first")).toBeTruthy();
    expect(within(panel).getByText(ACCESS_LEVELS_GLOSSARY.assist.description)).toBeTruthy();
    expect(within(panel).getByText("Sends or invites")).toBeTruthy();
    expect(within(panel).getByText("Changes in your apps")).toBeTruthy();
    expect(within(panel).getByText("Web & paid calls")).toBeTruthy();
    // The old, inconsistent words are gone.
    expect(within(panel).queryByText("App changes")).toBeNull();
    expect(within(panel).queryByText("Web / paid calls")).toBeNull();
    expect(panel.querySelector('[data-budget="egress"]')?.textContent).toBe("2 / 200");
  });
});
