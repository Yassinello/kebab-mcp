import { z } from "zod";
import { loadVaultYaml } from "../lib/yaml-safe";
import { getCallerVaultBackend } from "../lib/scoped";

export const vaultBatchReadSchema = {
  paths: z
    .array(z.string())
    .min(1)
    .max(20)
    .describe(
      "Array of paths to read, e.g. ['Projects/cadens.md', 'Journal/2026-04-01.md']. Max 20."
    ),
};

interface BatchReadResult {
  path: string;
  name: string;
  size: number;
  sha: string;
  frontmatter: Record<string, unknown> | null;
  /** B-03: the note opens a frontmatter block that cannot be read. */
  frontmatterUnreadable?: true;
  body: string;
  error?: string;
}

function parseFrontmatter(content: string): {
  frontmatter: Record<string, unknown> | null;
  unreadable: boolean;
  body: string;
} {
  let frontmatter: Record<string, unknown> | null = null;
  let unreadable = false;
  let body = content;

  if (content.startsWith("---")) {
    const endIndex = content.indexOf("\n---", 3);
    if (endIndex !== -1) {
      const yamlBlock = content.slice(4, endIndex);
      try {
        const parsed = loadVaultYaml(yamlBlock);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          frontmatter = parsed as Record<string, unknown>;
        } else if (parsed !== null && parsed !== undefined) {
          unreadable = true;
        }
      } catch {
        // B-03: a block that cannot be read is framed as untrusted.
        unreadable = true;
        // Invalid YAML — return raw content
      }
      body = content.slice(endIndex + 4).trimStart();
    }
  }

  return { frontmatter, unreadable, body };
}

export async function handleVaultBatchRead(params: { paths: string[] }) {
  const vault = getCallerVaultBackend();
  const results = await Promise.allSettled(
    params.paths.map(async (path): Promise<BatchReadResult> => {
      const file = await vault.read(path);
      const { frontmatter, unreadable, body } = parseFrontmatter(file.content);
      return {
        path: file.path,
        name: file.name,
        size: file.size,
        sha: file.sha,
        frontmatter,
        ...(unreadable ? { frontmatterUnreadable: true as const } : {}),
        body,
      };
    })
  );

  const output = results.map((result, i) => {
    if (result.status === "fulfilled") {
      return result.value;
    }
    const p = params.paths[i] ?? "";
    return {
      path: p,
      name: p.split("/").pop() || p,
      size: 0,
      sha: "",
      frontmatter: null,
      body: "",
      error: result.reason?.message || "Failed to read",
    };
  });

  const successCount = output.filter((r) => !r.error).length;

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            total: params.paths.length,
            success: successCount,
            failed: params.paths.length - successCount,
            results: output,
          },
          null,
          2
        ),
      },
    ],
  };
}
