import path from "node:path";
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from "electron";

export interface TrayActions {
  open(): void;
  quit(): void;
  /** Extra items (import, the jobcrane command, updates), shown above Quit. */
  extra?: () => MenuItemConstructorOptions[];
}

/** The menu bar (macOS) or notification area (Windows, Linux) icon that keeps the app reachable. */
export function createTray(buildDir: string, actions: TrayActions): { refresh(): void } {
  const icon =
    process.platform === "darwin"
      ? nativeImage.createFromPath(path.join(buildDir, "trayTemplate.png"))
      : nativeImage.createFromPath(path.join(buildDir, "tray.png"));
  if (process.platform === "darwin") icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip("Jobcrane");

  const refresh = () => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Jobcrane", click: actions.open },
        {
          label: "Open at login",
          type: "checkbox",
          checked: app.getLoginItemSettings().openAtLogin,
          click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
        },
        { type: "separator" },
        ...(actions.extra?.() ?? []),
        { label: "Quit Jobcrane", click: actions.quit },
      ]),
    );
  };
  // Windows and Linux: a left click opens the window, as people expect there.
  tray.on("click", () => {
    if (process.platform !== "darwin") actions.open();
  });
  refresh();
  return { refresh };
}
