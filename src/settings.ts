import { App, PluginSettingTab, Setting } from "obsidian";
import type LiveReadingPlugin from "./main";

export type ReadingScope = "tab" | "global";

export interface LiveReadingSettings {
  takeOverNativeToggle: boolean;
  scope: ReadingScope;
  allowCheckboxToggle: boolean;
  singleClickLinks: boolean;
  hideEditControls: boolean;
  showLineNumbers: boolean;
  hideEditingTools: boolean;
  lockInlineTitle: boolean;
  showStatusBadge: boolean;
}

export const DEFAULT_SETTINGS: LiveReadingSettings = {
  takeOverNativeToggle: true,
  scope: "tab",
  allowCheckboxToggle: true,
  singleClickLinks: true,
  hideEditControls: true,
  showLineNumbers: true,
  hideEditingTools: true,
  lockInlineTitle: true,
  showStatusBadge: true,
};

type BooleanSettingKey = {
  [K in keyof LiveReadingSettings]: LiveReadingSettings[K] extends boolean ? K : never;
}[keyof LiveReadingSettings];

interface ToggleSpec {
  key: BooleanSettingKey;
  name: string;
  desc: string;
  afterChange?: "refresh" | "statusBar";
}

const TOGGLE_SPECS: readonly ToggleSpec[] = [
  {
    key: "allowCheckboxToggle",
    name: "Allow toggling task checkboxes",
    desc: "Allow clicking task list checkboxes (- [ ] / - [x]) to check or uncheck them while keeping everything else strictly read-only.",
    afterChange: "refresh",
  },
  {
    key: "singleClickLinks",
    name: "Single-click to open links",
    desc: "Open internal wikilinks, Markdown links, external URLs, and tags with a single left-click (Ctrl/Cmd+Click or middle-click opens in a new tab).",
    afterChange: "refresh",
  },
  {
    key: "hideEditControls",
    name: "Hide edit-only controls",
    desc: "Hide block edit buttons (</>) and table row/column add and drag handles while in reading mode.",
    afterChange: "refresh",
  },
  {
    key: "showLineNumbers",
    name: "Show line numbers",
    desc: "Keep editor line numbers visible while in reading mode (when enabled in Obsidian's editor settings). Turn off to hide line numbers like native reading view.",
    afterChange: "refresh",
  },
  {
    key: "hideEditingTools",
    name: "Hide Markdown editing tools",
    desc: "Visually hide Markdown editing toolbars (such as Editing Toolbar or cMenu) while preserving layout space so note content never shifts.",
    afterChange: "refresh",
  },
  {
    key: "lockInlineTitle",
    name: "Lock inline title",
    desc: "Make the inline note title at the top of the editor non-editable while in reading mode.",
    afterChange: "refresh",
  },
  {
    key: "showStatusBadge",
    name: "Show status bar indicator",
    desc: "Display a clickable indicator in the status bar while reading a note.",
    afterChange: "statusBar",
  },
];

export class LiveReadingSettingTab extends PluginSettingTab {
  plugin: LiveReadingPlugin;

  constructor(app: App, plugin: LiveReadingPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    this.addToggle(containerEl, {
      key: "takeOverNativeToggle",
      name: "Take over native reading view",
      desc: "Intercept the reading view button and Ctrl/Cmd+E shortcut to enter Live Reading instead of the separate HTML reading view. You can still use the 'Open in native reading view' command anytime.",
    });

    new Setting(containerEl)
      .setName("Reading mode scope")
      .setDesc(
        "Choose whether toggling reading mode applies only to the current tab or all open Markdown tabs at once."
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("tab", "Current tab only")
          .addOption("global", "All Markdown tabs")
          .setValue(this.plugin.settings.scope)
          .onChange(async (value) => {
            this.plugin.settings.scope = value as ReadingScope;
            await this.plugin.saveSettings();
          })
      );

    for (const spec of TOGGLE_SPECS) {
      this.addToggle(containerEl, spec);
    }
  }

  private addToggle(containerEl: HTMLElement, spec: ToggleSpec): void {
    new Setting(containerEl)
      .setName(spec.name)
      .setDesc(spec.desc)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings[spec.key])
          .onChange(async (value) => {
            this.plugin.settings[spec.key] = value;
            await this.plugin.saveSettings();
            if (spec.afterChange === "refresh") this.plugin.refreshAllViews();
            else if (spec.afterChange === "statusBar") this.plugin.updateStatusBar();
          })
      );
  }
}
