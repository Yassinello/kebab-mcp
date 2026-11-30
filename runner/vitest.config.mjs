// The runner has no dependencies of its own. In the repository, `vitest`
// resolves from the root node_modules (`npm --prefix runner test`); the
// runner image does not ship it.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["test/**/*.test.mjs"],
    environment: "node",
  },
});
