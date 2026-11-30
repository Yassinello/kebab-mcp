/**
 * "Bring your brain" — read a `.dbrain` file in the browser. The file can
 * be larger than a serverless request accepts, so the page unzips it and
 * sends it to the instance one data file at a time
 * (/api/admin/brain/import). fflate is loaded only when a file is chosen.
 */

/** Largest file the page opens (a brain with every note well within the limits). */
export const MAX_BRAIN_FILE_BYTES = 200 * 1024 * 1024;

export interface BrainFileContents {
  manifest: unknown;
  /** Path → text of every data file (manifest and README excluded). */
  files: Record<string, string>;
}

export class BrainFileError extends Error {}

export async function readBrainFile(file: Blob): Promise<BrainFileContents> {
  if (file.size > MAX_BRAIN_FILE_BYTES) {
    throw new BrainFileError("This file is larger than 200 MB: it is not a brain file.");
  }
  const { unzipSync, strFromU8 } = await import("fflate");
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(new Uint8Array(await file.arrayBuffer()));
  } catch {
    throw new BrainFileError(
      "This file cannot be opened. Choose the .dbrain file made by “Take your brain to go”."
    );
  }
  const manifestBytes = raw["manifest.json"];
  if (!manifestBytes) {
    throw new BrainFileError(
      "This file has no manifest: it is not a brain file, or it was cut short during the download."
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(strFromU8(manifestBytes)) as unknown;
  } catch {
    throw new BrainFileError("The manifest of this file is unreadable.");
  }
  const files: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(raw)) {
    if (path === "manifest.json" || path === "README.txt" || path.endsWith("/")) continue;
    files[path] = strFromU8(bytes);
  }
  return { manifest, files };
}
