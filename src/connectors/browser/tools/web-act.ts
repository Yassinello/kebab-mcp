import {
  createBrowserSession,
  validatePublicUrl,
  assertLandedOutsideInstance,
  validateContextName,
  assertInteractiveContextAllowed,
  sanitizeError,
} from "../lib/browserbase";
import { clampNavTimeout } from "../lib/page-helpers";

type WebActParams = {
  url: string;
  actions: string[];
  nav_timeout_ms?: number | undefined;
  context_name?: string | undefined;
};

export async function handleWebAct(params: WebActParams) {
  await validatePublicUrl(params.url);
  const contextName = validateContextName(params.context_name || "default");
  assertInteractiveContextAllowed(contextName);
  const stagehand = await createBrowserSession(contextName);

  try {
    const page = stagehand.context.pages()[0];
    if (!page) throw new Error("Stagehand returned no page (unexpected state)");

    await page.goto(params.url, {
      waitUntil: "domcontentloaded",
      timeoutMs: clampNavTimeout(params.nav_timeout_ms),
    });
    // AGT-05: re-check where the navigation landed (redirects included).
    assertLandedOutsideInstance(page.url());

    const results: { action: string; status: string }[] = [];

    for (const action of params.actions) {
      try {
        await stagehand.act(action);
        results.push({ action, status: "done" });
      } catch (err: unknown) {
        results.push({ action, status: `failed: ${sanitizeError(err)}` });
        break; // Stop on first failure
      }

      // Random delay between actions to simulate human behavior
      const delay = 1000 + Math.random() * 2000;
      await new Promise((r) => setTimeout(r, delay));
    }

    const finalUrl = page.url();
    // AGT-05: the actions may have navigated (links, forms, redirects).
    assertLandedOutsideInstance(finalUrl);
    const summary = results.map((r) => `- ${r.action} → ${r.status}`).join("\n");

    return {
      content: [
        {
          type: "text" as const,
          text: `Actions performed on ${finalUrl}:\n\n${summary}`,
        },
      ],
    };
  } catch (err: unknown) {
    return {
      content: [
        { type: "text" as const, text: `Error acting on ${params.url}: ${sanitizeError(err)}` },
      ],
      isError: true,
    };
  } finally {
    await stagehand.close();
  }
}
