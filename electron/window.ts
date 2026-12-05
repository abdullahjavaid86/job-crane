import fs from "node:fs";
import { z } from "zod";
import { Appearance } from "../src/store/control.ts";

const OS_NAME: Partial<Record<NodeJS.Platform, string>> = { darwin: "mac", win32: "windows" };

/** The page switches to its desktop look when it sees this in the user agent. */
export function desktopUserAgent(base: string, version: string, platform: NodeJS.Platform): string {
  return `${base} JobcraneDesktop/${version} (${OS_NAME[platform] ?? "linux"})`;
}

/** The page's `--ground` and `--ink` (app.css), so the frame and the page match. */
export function themeColors(dark: boolean): { ground: string; ink: string } {
  return dark ? { ground: "#0f1a2c", ink: "#e6edf7" } : { ground: "#f2f5fa", ink: "#13213b" };
}

export interface FrameOptions {
  titleBarStyle?: "hiddenInset" | "hidden";
  trafficLightPosition?: { x: number; y: number };
  vibrancy?: "sidebar";
  visualEffectState?: "followWindow";
  titleBarOverlay?: { color: string; symbolColor: string; height: number };
  backgroundColor: string;
}

/** Each OS's own look: macOS and Windows draw their controls over the app; Linux keeps its frame. */
export function windowOptions(platform: NodeJS.Platform, dark: boolean): FrameOptions {
  const colors = themeColors(dark);
  if (platform === "darwin")
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 18, y: 18 },
      vibrancy: "sidebar",
      visualEffectState: "followWindow",
      // Transparent, so the sidebar's translucency shows; the page paints everything else.
      backgroundColor: "#00000000",
    };
  if (platform === "win32")
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: { color: colors.ground, symbolColor: colors.ink, height: 36 },
      backgroundColor: colors.ground,
    };
  return { backgroundColor: colors.ground };
}

/** Settings → Appearance, as reported by `GET /api/auth`; System when missing or unknown. */
export function themeSource(auth: unknown): Appearance {
  const parsed = z.object({ appearance: Appearance }).safeParse(auth);
  return parsed.success ? parsed.data.appearance : "system";
}

export const MIN_SIZE = { width: 900, height: 600 };

const WindowState = z.object({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
});
export type WindowState = z.infer<typeof WindowState>;

export const DEFAULT_STATE: WindowState = { width: 1280, height: 860, maximized: false };

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Enough of the title area on a screen to grab and move the window. */
const reachable = (s: WindowState, screens: Rect[]) =>
  s.x !== undefined &&
  s.y !== undefined &&
  screens.some(
    (d) =>
      s.x! + 100 <= d.x + d.width &&
      s.x! + s.width - 100 >= d.x &&
      s.y! >= d.y &&
      s.y! + 40 <= d.y + d.height,
  );

/** The saved window, kept on a screen that still exists and within sensible sizes. */
export function loadWindowState(file: string, screens: Rect[]): WindowState {
  let saved: WindowState;
  try {
    const parsed = WindowState.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (!parsed.success) return DEFAULT_STATE;
    saved = parsed.data;
  } catch {
    return DEFAULT_STATE;
  }
  const maxW = Math.max(...screens.map((d) => d.width), MIN_SIZE.width);
  const maxH = Math.max(...screens.map((d) => d.height), MIN_SIZE.height);
  const sized = {
    width: Math.min(Math.max(saved.width, MIN_SIZE.width), maxW),
    height: Math.min(Math.max(saved.height, MIN_SIZE.height), maxH),
    maximized: saved.maximized,
  };
  return reachable(saved, screens) ? { x: saved.x!, y: saved.y!, ...sized } : sized;
}

export function saveWindowState(file: string, state: WindowState): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}
