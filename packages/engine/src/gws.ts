import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type GwsRunner = (args: string[], timeoutMs?: number) => Promise<string>;

export interface GwsAuthStatus {
  installed: boolean;
  binaryPath: string | null;
  authenticated: boolean;
  tokenValid: boolean;
  user?: string;
  projectId?: string;
  scopes: string[];
  clientConfigPath: string;
  clientConfigExists: boolean;
  error?: string;
}

export interface CalendarEvent {
  calendar?: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
}

export interface EmailSummary {
  id: string;
  from: string;
  subject: string;
  date: string;
  labels?: string[];
  snippet?: string;
}

export interface EmailDetail {
  id: string;
  from?: string;
  to?: string;
  subject?: string;
  date?: string;
  body: string;
  truncated: boolean;
}

export interface TaskItem {
  id?: string;
  title: string;
  due?: string;
  status?: string;
  notes?: string;
  listTitle?: string;
}

export interface MeetingPrep {
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
  hangoutLink?: string;
  htmlLink?: string;
  attendeeCount: number;
  attendees: Array<{ email: string; responseStatus?: string }>;
}

export interface ProbeResult {
  ok: boolean;
  count?: number;
  error?: string;
}

const ALLOWED_COMMAND_PREFIXES: ReadonlyArray<readonly string[]> = [
  ["auth", "status"],
  ["calendar", "+agenda"],
  ["calendar", "events", "list"],
  ["gmail", "+triage"],
  ["gmail", "+read"],
  ["gmail", "users", "messages", "list"],
  ["gmail", "users", "messages", "get"],
  ["tasks", "tasklists", "list"],
  ["tasks", "tasks", "list"],
  ["workflow", "+standup-report"],
  ["workflow", "+meeting-prep"],
  ["drive", "files", "list"],
];

export function assertReadOnlyGwsArgs(args: readonly string[]): void {
  if (!args || args.length < 2) {
    throw new Error("Blocked gws command: only strictly read-only commands are permitted.");
  }
  const matched = ALLOWED_COMMAND_PREFIXES.some(
    (prefix) =>
      args.length >= prefix.length &&
      prefix.every((token, idx) => args[idx] === token),
  );
  if (!matched) {
    throw new Error(
      `Blocked non-read-only gws command "${args.slice(0, 4).join(" ")}": BriefDesk enforces read-only access.`,
    );
  }
}

export function parseGwsJson<T>(stdout: string): T {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error("Empty JSON output from gws CLI");
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Some gws builds or wrappers prepend diagnostic lines before the JSON object/array.
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trimStart();
      if (line.startsWith("{") || line.startsWith("[")) {
        const candidate = lines.slice(i).join("\n").trim();
        try {
          return JSON.parse(candidate) as T;
        } catch {
          // Leading diagnostic line like "[INFO] ..." — keep scanning
        }
      }
    }
    throw new Error(`Unable to parse gws JSON output: ${trimmed.slice(0, 160)}`);
  }
}

export function defaultGwsConfigDir(): string {
  return path.join(os.homedir(), ".config", "gws");
}

export function resolveGwsBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.BRIEFDESK_GWS_BIN && fs.existsSync(env.BRIEFDESK_GWS_BIN)) {
    return env.BRIEFDESK_GWS_BIN;
  }

  const candidates: string[] = [];
  if (process.platform === "win32") {
    const appData = env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    candidates.push(
      path.join(appData, "npm", "node_modules", "@googleworkspace", "cli", "bin", "gws.exe"),
      path.join(localAppData, "pnpm", "global", "5", "node_modules", "@googleworkspace", "cli", "bin", "gws.exe"),
      path.join(appData, "npm", "gws.exe"),
    );
  } else {
    candidates.push(
      "/usr/local/bin/gws",
      "/opt/homebrew/bin/gws",
      path.join(os.homedir(), ".npm-global", "bin", "gws"),
    );
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }

  const pathDirs = (env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const directExe = path.join(dir, process.platform === "win32" ? "gws.exe" : "gws");
    if (fs.existsSync(directExe)) {
      return directExe;
    }
    if (process.platform === "win32") {
      const siblingExe = path.join(
        dir,
        "node_modules",
        "@googleworkspace",
        "cli",
        "bin",
        "gws.exe",
      );
      if (fs.existsSync(siblingExe)) {
        return siblingExe;
      }
    }
  }

  return null;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

export interface GwsAdapterOptions {
  runner?: GwsRunner;
  binaryPath?: string | null;
  defaultTimeoutMs?: number;
}

export class GwsAdapter {
  private readonly customRunner?: GwsRunner;
  private readonly overrideBinaryPath?: string | null;
  private readonly defaultTimeoutMs: number;
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  constructor(opts: GwsAdapterOptions = {}) {
    this.customRunner = opts.runner;
    this.overrideBinaryPath = opts.binaryPath;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 12000;
  }

  getBinaryPath(): string | null {
    if (this.overrideBinaryPath !== undefined) return this.overrideBinaryPath;
    return resolveGwsBinary();
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async runReadOnly(args: string[], timeoutMs = this.defaultTimeoutMs): Promise<string> {
    assertReadOnlyGwsArgs(args);

    if (this.customRunner) {
      return this.customRunner(args, timeoutMs);
    }

    const bin = this.getBinaryPath();
    if (!bin) {
      throw new Error("gws CLI is not installed. Open BriefDesk -> Google Workspace to install it.");
    }

    const { stdout } = await execFileAsync(bin, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  }

  private async cached<T>(
    key: string,
    ttlMs: number,
    refresh: boolean,
    loader: () => Promise<T>,
  ): Promise<T> {
    if (!refresh) {
      const hit = this.cache.get(key) as CacheEntry<T> | undefined;
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }
    const value = await loader();
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }

  async getAuthStatus(): Promise<GwsAuthStatus> {
    const clientConfigPath = path.join(defaultGwsConfigDir(), "client_secret.json");
    const clientConfigExists = fs.existsSync(clientConfigPath);
    const binaryPath = this.getBinaryPath();

    if (!binaryPath && !this.customRunner) {
      return {
        installed: false,
        binaryPath: null,
        authenticated: false,
        tokenValid: false,
        scopes: [],
        clientConfigPath,
        clientConfigExists,
        error: "gws CLI not found",
      };
    }

    try {
      const raw = await this.runReadOnly(["auth", "status"], 8000);
      const parsed = parseGwsJson<{
        user?: string;
        project_id?: string;
        token_valid?: boolean;
        has_refresh_token?: boolean;
        scopes?: string[];
        client_config?: string;
        client_config_exists?: boolean;
      }>(raw);

      const tokenValid = Boolean(parsed.token_valid);
      const authenticated = Boolean(tokenValid || parsed.has_refresh_token);
      return {
        installed: true,
        binaryPath,
        authenticated,
        tokenValid,
        user: parsed.user,
        projectId: parsed.project_id,
        scopes: Array.isArray(parsed.scopes) ? parsed.scopes : [],
        clientConfigPath: parsed.client_config || clientConfigPath,
        clientConfigExists: parsed.client_config_exists ?? clientConfigExists,
      };
    } catch (err) {
      return {
        installed: true,
        binaryPath,
        authenticated: false,
        tokenValid: false,
        scopes: [],
        clientConfigPath,
        clientConfigExists,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getCalendarAgenda(opts: {
    days?: number;
    timezone?: string;
    refresh?: boolean;
  } = {}): Promise<{ count: number; events: CalendarEvent[]; timeMin?: string; timeMax?: string }> {
    const days = Math.max(1, Math.min(opts.days ?? 1, 14));
    const key = `agenda:${days}:${opts.timezone ?? "default"}`;
    return this.cached(key, 60_000, Boolean(opts.refresh), async () => {
      const args = ["calendar", "+agenda", "--format", "json"];
      if (days === 1) {
        args.push("--today");
      } else {
        args.push("--days", String(days));
      }
      if (opts.timezone) {
        args.push("--timezone", opts.timezone);
      }
      const raw = await this.runReadOnly(args);
      const data = parseGwsJson<{
        count?: number;
        events?: CalendarEvent[];
        timeMin?: string;
        timeMax?: string;
      }>(raw);
      const events = Array.isArray(data.events) ? data.events : [];
      return {
        count: typeof data.count === "number" ? data.count : events.length,
        events,
        timeMin: data.timeMin,
        timeMax: data.timeMax,
      };
    });
  }

  async getUnreadEmails(opts: {
    limit?: number;
    includePromotions?: boolean;
    refresh?: boolean;
  } = {}): Promise<{ messages: EmailSummary[]; query: string; resultSizeEstimate: number }> {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 50));
    const includePromotions = Boolean(opts.includePromotions);
    const query = includePromotions
      ? "is:unread"
      : "is:unread -category:promotions -category:social";
    const key = `unread:${limit}:${includePromotions}`;
    return this.cached(key, 45_000, Boolean(opts.refresh), async () => {
      const raw = await this.runReadOnly([
        "gmail",
        "+triage",
        "--max",
        String(limit),
        "--query",
        query,
        "--labels",
        "--format",
        "json",
      ]);
      const data = parseGwsJson<{
        messages?: EmailSummary[];
        query?: string;
        resultSizeEstimate?: number;
      }>(raw);
      const messages = Array.isArray(data.messages) ? data.messages : [];
      return {
        messages,
        query: data.query ?? query,
        resultSizeEstimate:
          typeof data.resultSizeEstimate === "number" ? data.resultSizeEstimate : messages.length,
      };
    });
  }

  async searchEmails(query: string, limit = 15): Promise<EmailSummary[]> {
    const safeLimit = Math.max(1, Math.min(limit, 30));
    const trimmed = query.trim();
    if (!trimmed) return [];
    const raw = await this.runReadOnly([
      "gmail",
      "+triage",
      "--max",
      String(safeLimit),
      "--query",
      trimmed,
      "--labels",
      "--format",
      "json",
    ]);
    const data = parseGwsJson<{ messages?: EmailSummary[] }>(raw);
    return Array.isArray(data.messages) ? data.messages : [];
  }

  async readEmail(messageId: string): Promise<EmailDetail> {
    const cleanId = messageId.trim();
    if (!cleanId || !/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      throw new Error("Invalid Gmail message_id");
    }
    const raw = await this.runReadOnly([
      "gmail",
      "+read",
      "--id",
      cleanId,
      "--headers",
      "--format",
      "json",
    ]);
    const data = parseGwsJson<Record<string, unknown>>(raw);
    const plainCandidate =
      (typeof data.body_text === "string" && data.body_text.trim()) ||
      (typeof data.body === "string" && data.body.trim()) ||
      (typeof data.text === "string" && data.text.trim()) ||
      (typeof data.snippet === "string" && data.snippet.trim()) ||
      "";
    const rawBody =
      plainCandidate ||
      (typeof data.body_html === "string" && data.body_html.trim()
        ? data.body_html
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<\/(p|div|br|h[1-6]|li|tr)>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/gi, " ")
            .replace(/&amp;/gi, "&")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        : "");
    const MAX_BODY = 8000;
    const truncated = rawBody.length > MAX_BODY;
    return {
      id: cleanId,
      from: typeof data.from === "string" ? data.from : undefined,
      to: typeof data.to === "string" ? data.to : undefined,
      subject: typeof data.subject === "string" ? data.subject : undefined,
      date: typeof data.date === "string" ? data.date : undefined,
      body: truncated ? `${rawBody.slice(0, MAX_BODY)}\n...[truncated]` : rawBody,
      truncated,
    };
  }

  async getStandupReport(refresh = false): Promise<{
    date?: string;
    meetingCount: number;
    meetings: CalendarEvent[];
    taskCount: number;
    tasks: TaskItem[];
  }> {
    return this.cached("standup", 60_000, refresh, async () => {
      const raw = await this.runReadOnly(["workflow", "+standup-report", "--format", "json"]);
      const data = parseGwsJson<{
        date?: string;
        meetingCount?: number;
        meetings?: CalendarEvent[];
        taskCount?: number;
        tasks?: TaskItem[];
      }>(raw);
      const meetings = Array.isArray(data.meetings) ? data.meetings : [];
      const tasks = Array.isArray(data.tasks) ? data.tasks : [];
      return {
        date: data.date,
        meetingCount: typeof data.meetingCount === "number" ? data.meetingCount : meetings.length,
        meetings,
        taskCount: typeof data.taskCount === "number" ? data.taskCount : tasks.length,
        tasks,
      };
    });
  }

  async getMeetingPrep(calendar?: string): Promise<MeetingPrep | null> {
    const args = ["workflow", "+meeting-prep", "--format", "json"];
    if (calendar && calendar.trim()) {
      args.push("--calendar", calendar.trim());
    }
    try {
      const raw = await this.runReadOnly(args);
      const data = parseGwsJson<Partial<MeetingPrep>>(raw);
      if (!data.summary) return null;
      return {
        summary: data.summary,
        start: data.start ?? "",
        end: data.end ?? "",
        location: data.location,
        description: data.description,
        hangoutLink: data.hangoutLink,
        htmlLink: data.htmlLink,
        attendeeCount: typeof data.attendeeCount === "number" ? data.attendeeCount : 0,
        attendees: Array.isArray(data.attendees) ? data.attendees : [],
      };
    } catch {
      return null;
    }
  }

  async verifyReadAccess(): Promise<{
    calendar: ProbeResult;
    gmail: ProbeResult;
    tasks: ProbeResult;
  }> {
    const [calRes, mailRes, taskRes] = await Promise.allSettled([
      this.getCalendarAgenda({ days: 1, refresh: true }),
      this.getUnreadEmails({ limit: 5, includePromotions: true, refresh: true }),
      this.getStandupReport(true),
    ]);

    return {
      calendar:
        calRes.status === "fulfilled"
          ? { ok: true, count: calRes.value.count }
          : { ok: false, error: calRes.reason instanceof Error ? calRes.reason.message : String(calRes.reason) },
      gmail:
        mailRes.status === "fulfilled"
          ? { ok: true, count: mailRes.value.resultSizeEstimate }
          : { ok: false, error: mailRes.reason instanceof Error ? mailRes.reason.message : String(mailRes.reason) },
      tasks:
        taskRes.status === "fulfilled"
          ? { ok: true, count: taskRes.value.taskCount }
          : { ok: false, error: taskRes.reason instanceof Error ? taskRes.reason.message : String(taskRes.reason) },
    };
  }
}
