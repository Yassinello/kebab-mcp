/**
 * FIX-01 (personal-brain CDC) — `notion_search` must not assume a "title"
 * property holds rich text. Notion's `/search` also returns databases, whose
 * `properties` are schema definitions (`title: {}`), which used to throw
 * "t.title.map is not a function".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { searchNotion } from "../notion-api";

const fetchSpy = vi.fn();
const TOKENS = { NOTION_API_KEY: "ntn-test" };

function searchResponse(results: unknown[]): Response {
  return new Response(JSON.stringify({ results }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const base = { url: "https://notion.so/x", last_edited_time: "2026-11-26T10:00:00.000Z" };

describe("FIX-01 — notion_search title shapes", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    fetchSpy.mockReset();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("reads a page title from its rich-text title property", async () => {
    fetchSpy.mockResolvedValue(
      searchResponse([
        {
          ...base,
          id: "page-1",
          properties: {
            Name: { type: "title", title: [{ plain_text: "Road" }, { plain_text: "map" }] },
          },
        },
      ])
    );
    const [page] = await searchNotion(TOKENS, "road");
    expect(page?.title).toBe("Roadmap");
    expect(page?.properties).toEqual({ Name: "Roadmap" });
  });

  it("does not throw on a database result whose title property is a schema object", async () => {
    fetchSpy.mockResolvedValue(
      searchResponse([
        {
          ...base,
          id: "db-1",
          object: "database",
          title: [{ plain_text: "Clients" }],
          properties: {
            Name: { type: "title", title: {} },
            Tags: { type: "multi_select", multi_select: { options: [] } },
            Notes: { type: "rich_text", rich_text: {} },
          },
        },
      ])
    );
    const [db] = await searchNotion(TOKENS, "clients");
    expect(db?.title).toBe("Clients");
    expect(db?.properties).toEqual({});
  });

  it("falls back to (untitled) when no title is usable", async () => {
    fetchSpy.mockResolvedValue(
      searchResponse([
        { ...base, id: "db-2", properties: { Name: { type: "title", title: {} } } },
        { ...base, id: "page-2", properties: { Name: { type: "title" } } },
        { ...base, id: "page-3" },
        { ...base, id: "page-4", properties: { Name: { type: "title", title: [{}, null] } } },
      ])
    );
    const pages = await searchNotion(TOKENS, "x");
    expect(pages.map((p) => p.title)).toEqual(["(untitled)", "(untitled)", "(untitled)", ""]);
  });
});
