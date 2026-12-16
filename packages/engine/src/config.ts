import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 4829;
export const DEFAULT_HOST = "127.0.0.1" as const;

export interface EngineConfig {
  port: number;
  host: typeof DEFAULT_HOST;
  dataDir: string;
  authToken: string;
  timezone?: string;
}

interface PersistedConfigFile {
  port?: number;
  timezone?: string;
}

export function resolveDataDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim().length > 0) {
    return path.resolve(overrideDir);
  }
  if (process.env.BRIEFDESK_DATA_DIR && process.env.BRIEFDESK_DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.BRIEFDESK_DATA_DIR);
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "BriefDesk");
  }
  return path.join(os.homedir(), ".local", "share", "briefdesk");
}

function readOrCreateAuthToken(dataDir: string): string {
  const tokenPath = path.join(dataDir, "auth-token");
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(existing)) {
      return existing;
    }
  }
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenPath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}

function readConfigFile(dataDir: string): PersistedConfigFile {
  const cfgPath = path.join(dataDir, "config.json");
  if (!fs.existsSync(cfgPath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as PersistedConfigFile;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function loadOrCreateConfig(overrideDir?: string): EngineConfig {
  const dataDir = resolveDataDir(overrideDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const fileCfg = readConfigFile(dataDir);

  const envPort = process.env.BRIEFDESK_PORT ? Number(process.env.BRIEFDESK_PORT) : undefined;
  const candidatePort = envPort ?? fileCfg.port ?? DEFAULT_PORT;
  const port =
    Number.isInteger(candidatePort) && candidatePort > 0 && candidatePort <= 65535
      ? candidatePort
      : DEFAULT_PORT;

  const authToken = readOrCreateAuthToken(dataDir);
  const timezone =
    typeof fileCfg.timezone === "string" && fileCfg.timezone.trim().length > 0
      ? fileCfg.timezone.trim()
      : undefined;

  return {
    port,
    host: DEFAULT_HOST,
    dataDir,
    authToken,
    timezone,
  };
}

export function verifyBearerHeader(header: string | undefined, expectedToken: string): boolean {
  if (!header || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const provided = match[1].trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
