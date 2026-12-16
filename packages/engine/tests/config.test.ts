import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PORT,
  loadOrCreateConfig,
  resolveDataDir,
  verifyBearerHeader,
} from "../src/config.js";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "briefdesk-cfg-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("config & bearer auth", () => {
  it("creates a 256-bit hex auth-token once and reuses it on subsequent loads", () => {
    const dir = makeTempDir();
    const first = loadOrCreateConfig(dir);
    expect(first.host).toBe("127.0.0.1");
    expect(first.port).toBe(DEFAULT_PORT);
    expect(first.dataDir).toBe(dir);
    expect(first.authToken).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(dir, "auth-token"))).toBe(true);

    const second = loadOrCreateConfig(dir);
    expect(second.authToken).toBe(first.authToken);
  });

  it("respects port and timezone overrides from config.json", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ port: 4912, timezone: "Asia/Kolkata" }),
      "utf8",
    );
    const cfg = loadOrCreateConfig(dir);
    expect(cfg.port).toBe(4912);
    expect(cfg.timezone).toBe("Asia/Kolkata");
    expect(cfg.host).toBe("127.0.0.1");
  });

  it("verifies bearer header in constant time and rejects invalid headers", () => {
    const token = "a".repeat(64);
    expect(verifyBearerHeader(`Bearer ${token}`, token)).toBe(true);
    expect(verifyBearerHeader(`bearer ${token}`, token)).toBe(true);
    expect(verifyBearerHeader(undefined, token)).toBe(false);
    expect(verifyBearerHeader("", token)).toBe(false);
    expect(verifyBearerHeader(`Basic ${token}`, token)).toBe(false);
    expect(verifyBearerHeader(`Bearer ${"a".repeat(63)}`, token)).toBe(false);
    expect(verifyBearerHeader(`Bearer ${"b".repeat(64)}`, token)).toBe(false);
  });

  it("resolves default dataDir under LOCALAPPDATA on Windows or explicit override", () => {
    const custom = makeTempDir();
    expect(resolveDataDir(custom)).toBe(custom);
    const def = resolveDataDir();
    expect(def.toLowerCase()).toContain("briefdesk");
  });
});
