// The trains code is meant to move out of Kondo one day: only the two adapter
// files (server.ts, web.tsx) may import from outside src/tools/trains.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../src/tools/trains");
const adapters = new Set(["server.ts", "web.tsx"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("trains code boundary", () => {
  it("keeps Kondo imports to the adapters", () => {
    const leaks = files(root)
      .filter((f) => /\.(ts|tsx)$/.test(f) && !adapters.has(relative(root, f)))
      .flatMap((f) =>
        [...readFileSync(f, "utf8").matchAll(/from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/g)]
          .map((m) => m[1] ?? m[2] ?? "")
          .filter((spec) => spec.startsWith(".") && !resolve(join(f, ".."), spec).startsWith(root))
          .map((spec) => `${relative(root, f)} → ${spec}`),
      );
    expect(leaks).toEqual([]);
  });
});
