import type { MenuItemConstructorOptions } from "electron";

export interface MenuActions {
  /** Shows a dashboard section, e.g. "#/jobs". */
  navigate(hash: string): void;
  newRun(): void;
  openReleases(): void;
  reportProblem(): void;
  openWebsite(): void;
  openCompany(): void;
}

const SECTIONS = [
  ["Overview", "#/overview"],
  ["Jobs", "#/jobs"],
  ["Runs", "#/runs"],
  ["Schedules", "#/schedules"],
  ["Settings", "#/settings"],
] as const;

/** The menu bar, laid out the way each OS expects. */
export function appMenuTemplate(
  platform: NodeJS.Platform,
  a: MenuActions,
): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const settings: MenuItemConstructorOptions = {
    label: "Settings…",
    accelerator: "CmdOrCtrl+,",
    click: () => a.navigate("#/settings"),
  };
  const appMenu: MenuItemConstructorOptions[] = mac
    ? [
        {
          label: "Jobcrane",
          submenu: [
            { role: "about" },
            { type: "separator" },
            settings,
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
      ]
    : [];
  return [
    ...appMenu,
    {
      label: "File",
      submenu: [
        { label: "New run", accelerator: "CmdOrCtrl+N", click: a.newRun },
        { type: "separator" },
        ...(mac ? [] : [settings, { type: "separator" } as const]),
        { role: "close" },
        ...(mac ? [] : [{ role: "quit" } as const]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        ...SECTIONS.map(([label, hash], i): MenuItemConstructorOptions => ({
          label,
          accelerator: `CmdOrCtrl+${i + 1}`,
          click: () => a.navigate(hash),
        })),
        { type: "separator" },
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu", label: "Window" },
    {
      role: "help",
      label: "Help",
      submenu: [
        { label: "Jobcrane website", click: a.openWebsite },
        { label: "Made by Cranedev.io", click: a.openCompany },
        { type: "separator" },
        { label: "Jobcrane releases", click: a.openReleases },
        { label: "Report a problem", click: a.reportProblem },
      ],
    },
  ];
}

/** The parts of Electron's context-menu params this uses. */
export interface ContextParams {
  isEditable: boolean;
  selectionText: string;
  misspelledWord: string;
  dictionarySuggestions: string[];
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
}

/** Right-click: spelling fixes and editing in text fields; Copy for selected text elsewhere. */
export function contextMenuTemplate(
  p: ContextParams,
  replaceMisspelling: (word: string) => void,
): MenuItemConstructorOptions[] {
  if (p.isEditable) {
    const fixes: MenuItemConstructorOptions[] = p.misspelledWord
      ? [
          ...p.dictionarySuggestions.slice(0, 5).map((word): MenuItemConstructorOptions => ({
            label: word,
            click: () => replaceMisspelling(word),
          })),
          { type: "separator" },
        ]
      : [];
    return [
      ...fixes,
      { role: "cut", enabled: p.editFlags.canCut },
      { role: "copy", enabled: p.editFlags.canCopy },
      { role: "paste", enabled: p.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", enabled: p.editFlags.canSelectAll },
    ];
  }
  return p.selectionText.trim() ? [{ role: "copy" }] : [];
}
