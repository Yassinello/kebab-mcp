import { z } from "zod";
import { getCallerVaultBackend } from "../lib/scoped";

export const vaultMoveSchema = {
  from: z.string().describe("Current path, e.g. Inbox/note.md"),
  to: z.string().describe("New path, e.g. Veille/note.md"),
  message: z.string().optional().describe("Change message (the Git commit message on GitHub)"),
  overwrite: z
    .boolean()
    .optional()
    .describe(
      "Replace the note already at the destination (default false: the move is refused when the destination exists)"
    ),
};

export async function handleVaultMove(params: {
  from: string;
  to: string;
  message?: string | undefined;
  overwrite?: boolean | undefined;
}) {
  const commitMsg = params.message || `Move ${params.from} → ${params.to} via Doggybrain`;

  const result = await getCallerVaultBackend().move(params.from, params.to, {
    message: commitMsg,
    overwrite: params.overwrite === true,
  });

  if (result.deleteError !== undefined) {
    const msg = result.deleteError;
    // Write succeeded but delete failed — note is duplicated
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              success: false,
              action: "partial_move",
              from: params.from,
              to: params.to,
              warning: `Note copied to ${params.to} but failed to delete original: ${msg}. Manual cleanup needed.`,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          { success: true, action: "moved", from: params.from, to: params.to },
          null,
          2
        ),
      },
    ],
  };
}
