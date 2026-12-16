import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  defaultGwsConfigDir,
  GwsAdapter,
  resolveGwsBinary,
  type GwsAuthStatus,
} from "./gws.js";

const execFileAsync = promisify(execFile);

export interface OnboardingPrereqs {
  nodeInstalled: boolean;
  nodeVersion?: string;
  npmInstalled: boolean;
  gcloudInstalled: boolean;
  gwsStatus: GwsAuthStatus;
}

export function validateClientSecretJson(
  rawJson: string,
): { ok: true; clientId: string; projectId?: string } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "JSON root must be an object." };
  }

  const root = parsed as Record<string, unknown>;
  const section = (root.installed ?? root.web) as Record<string, unknown> | undefined;
  if (!section || typeof section !== "object") {
    return {
      ok: false,
      error: 'Expected a Google Desktop OAuth JSON containing an "installed" credentials object.',
    };
  }

  const clientId = typeof section.client_id === "string" ? section.client_id.trim() : "";
  if (!clientId || !clientId.includes(".apps.googleusercontent.com")) {
    return {
      ok: false,
      error: 'Missing valid Google OAuth "client_id" (*.apps.googleusercontent.com).',
    };
  }

  const projectId = typeof section.project_id === "string" ? section.project_id.trim() : undefined;
  return { ok: true, clientId, projectId };
}

export function importClientSecret(
  sourcePath: string,
  targetDir: string = defaultGwsConfigDir(),
): { ok: true; destPath: string; clientId: string; projectId?: string } | { ok: false; error: string } {
  if (!fs.existsSync(sourcePath)) {
    return { ok: false, error: `Source file not found: ${sourcePath}` };
  }
  const raw = fs.readFileSync(sourcePath, "utf8");
  const validation = validateClientSecretJson(raw);
  if (!validation.ok) {
    return validation;
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const destPath = path.join(targetDir, "client_secret.json");
  fs.writeFileSync(destPath, raw, { encoding: "utf8", mode: 0o600 });
  return {
    ok: true,
    destPath,
    clientId: validation.clientId,
    projectId: validation.projectId,
  };
}

async function commandExists(cmd: string, args: string[] = ["--version"]): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, {
      timeout: 4000,
      windowsHide: true,
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd),
    });
    return true;
  } catch {
    return false;
  }
}

export async function checkOnboardingPrereqs(gws: GwsAdapter): Promise<OnboardingPrereqs> {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const gcloudCmd = process.platform === "win32" ? "gcloud.cmd" : "gcloud";

  const [npmInstalled, gcloudInstalled, gwsStatus] = await Promise.all([
    commandExists(npmCmd),
    commandExists(gcloudCmd),
    gws.getAuthStatus(),
  ]);

  return {
    nodeInstalled: true,
    nodeVersion: process.version,
    npmInstalled,
    gcloudInstalled,
    gwsStatus,
  };
}

export function installGwsCli(onLog: (line: string) => void): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    onLog("Running: npm install -g @googleworkspace/cli");
    const child = spawn(npmCmd, ["install", "-g", "@googleworkspace/cli"], {
      windowsHide: true,
      shell: process.platform === "win32",
    });

    child.stdout.on("data", (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim());
      }
    });
    child.stderr.on("data", (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim());
      }
    });
    child.on("error", (err) => {
      resolve({ ok: false, error: err.message });
    });
    child.on("close", (code) => {
      if (code === 0) {
        onLog("gws CLI installed successfully.");
        resolve({ ok: true });
      } else {
        resolve({ ok: false, error: `npm exited with code ${code}` });
      }
    });
  });
}

export function launchGwsAuthLogin(
  onLog: (line: string) => void,
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const bin = resolveGwsBinary();
    if (!bin) {
      resolve({ ok: false, error: "gws CLI is not installed yet." });
      return;
    }
    const scopes = [
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/tasks.readonly",
    ].join(",");

    onLog(`Launching Google sign-in via ${bin} auth login ...`);
    const child = spawn(bin, ["auth", "login", "--scopes", scopes], {
      windowsHide: true,
    });

    child.stdout.on("data", (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim());
      }
    });
    child.stderr.on("data", (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim());
      }
    });
    child.on("error", (err) => {
      resolve({ ok: false, error: err.message });
    });
    child.on("close", (code) => {
      if (code === 0) {
        onLog("Google Workspace OAuth authorization completed.");
        resolve({ ok: true });
      } else {
        resolve({ ok: false, error: `gws auth login exited with code ${code}` });
      }
    });
  });
}
