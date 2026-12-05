import { describe, expect, it } from "vitest";
import { appMenuTemplate, contextMenuTemplate, type MenuActions } from "../electron/menu.ts";

type Item = {
  label?: string;
  role?: string;
  accelerator?: string;
  submenu?: Item[];
  click?: () => void;
  type?: string;
  enabled?: boolean;
};

function actions() {
  const calls: string[] = [];
  const a: MenuActions = {
    navigate: (hash) => calls.push(`navigate ${hash}`),
    newRun: () => calls.push("new run"),
    openReleases: () => calls.push("releases"),
    reportProblem: () => calls.push("report"),
    openWebsite: () => calls.push("website"),
    openCompany: () => calls.push("company"),
  };
  return { a, calls };
}

const labels = (items: Item[]) => items.map((i) => i.label ?? i.role);
const find = (items: Item[], label: string) => items.find((i) => (i.label ?? i.role) === label)!;

describe("appMenuTemplate", () => {
  it("macOS: app menu first, then File, Edit, View, Window, Help", () => {
    const t = appMenuTemplate("darwin", actions().a) as Item[];
    expect(labels(t)).toEqual(["Jobcrane", "File", "Edit", "View", "Window", "Help"]);
    const appMenu = t[0]!.submenu!;
    expect(labels(appMenu)).toContain("about");
    expect(find(appMenu, "Settings…").accelerator).toBe("CmdOrCtrl+,");
    expect(labels(appMenu)).toContain("quit");
  });

  it("Windows and Linux: no app menu; Settings and Quit live in File", () => {
    for (const platform of ["win32", "linux"] as const) {
      const t = appMenuTemplate(platform, actions().a) as Item[];
      expect(labels(t)).toEqual(["File", "Edit", "View", "Window", "Help"]);
      const file = t[0]!.submenu!;
      expect(find(file, "Settings…").accelerator).toBe("CmdOrCtrl+,");
      expect(labels(file)).toContain("quit");
    }
  });

  it("View goes to each section with ⌘1–⌘5", () => {
    const { a, calls } = actions();
    const view = find(appMenuTemplate("darwin", a) as Item[], "View").submenu!;
    const sections = [
      ["Overview", "CmdOrCtrl+1", "#/overview"],
      ["Jobs", "CmdOrCtrl+2", "#/jobs"],
      ["Runs", "CmdOrCtrl+3", "#/runs"],
      ["Schedules", "CmdOrCtrl+4", "#/schedules"],
      ["Settings", "CmdOrCtrl+5", "#/settings"],
    ] as const;
    for (const [label, key, hash] of sections) {
      const item = find(view, label);
      expect(item.accelerator).toBe(key);
      item.click!();
      expect(calls.at(-1)).toBe(`navigate ${hash}`);
    }
    expect(labels(view)).toEqual(
      expect.arrayContaining(["reload", "resetZoom", "zoomIn", "zoomOut", "togglefullscreen"]),
    );
  });

  it("Help links to the website and Cranedev.io first, then releases and problem reports", () => {
    const { a, calls } = actions();
    const help = find(appMenuTemplate("darwin", a) as Item[], "Help").submenu!;
    expect(labels(help.filter((i) => i.type !== "separator"))).toEqual([
      "Jobcrane website",
      "Made by Cranedev.io",
      "Jobcrane releases",
      "Report a problem",
    ]);
    find(help, "Jobcrane website").click!();
    find(help, "Made by Cranedev.io").click!();
    expect(calls).toEqual(["website", "company"]);
  });

  it("File has New run (⌘N); Help opens releases and the problem report", () => {
    const { a, calls } = actions();
    const t = appMenuTemplate("darwin", a) as Item[];
    const newRun = find(find(t, "File").submenu!, "New run");
    expect(newRun.accelerator).toBe("CmdOrCtrl+N");
    newRun.click!();
    const help = find(t, "Help").submenu!;
    find(help, "Jobcrane releases").click!();
    find(help, "Report a problem").click!();
    expect(calls).toEqual(["new run", "releases", "report"]);
  });

  it("Edit has the standard editing roles", () => {
    const edit = find(appMenuTemplate("linux", actions().a) as Item[], "Edit").submenu!;
    expect(labels(edit)).toEqual(
      expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll"]),
    );
  });
});

describe("contextMenuTemplate", () => {
  it("text field: spelling fixes first, then cut, copy, paste, select all", () => {
    const replaced: string[] = [];
    const t = contextMenuTemplate(
      {
        isEditable: true,
        selectionText: "teh",
        misspelledWord: "teh",
        dictionarySuggestions: ["the", "tech"],
        editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
      },
      (w) => replaced.push(w),
    ) as Item[];
    expect(labels(t).slice(0, 2)).toEqual(["the", "tech"]);
    t[0]!.click!();
    expect(replaced).toEqual(["the"]);
    expect(labels(t)).toEqual(expect.arrayContaining(["cut", "copy", "paste", "selectAll"]));
  });
  it("selected page text: copy only", () => {
    const t = contextMenuTemplate(
      {
        isEditable: false,
        selectionText: "Senior engineer",
        misspelledWord: "",
        dictionarySuggestions: [],
        editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: true },
      },
      () => {},
    ) as Item[];
    expect(labels(t)).toEqual(["copy"]);
  });
  it("nothing selected outside a field: no menu", () => {
    const t = contextMenuTemplate(
      {
        isEditable: false,
        selectionText: "",
        misspelledWord: "",
        dictionarySuggestions: [],
        editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
      },
      () => {},
    );
    expect(t).toEqual([]);
  });
});
