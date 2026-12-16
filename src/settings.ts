import { App, PluginSettingTab, Setting } from "obsidian";
import type LiveReadingPlugin from "./main";

export type ReadingScope = "tab" | "global";

export interface LiveReadingSettings {
  /** Take over Obsidian's native Reading Mode toggle (Ctrl+E & top-right button). */
  takeOverNativeToggle: boolean;
  /** Whether toggling reading mode affects only the active tab or all open Markdown tabs. */
  scope: ReadingScope;
  /** Allow toggling task list checkboxes (- [ ] / - [x]) while in Live Reading mode. */
  allowCheckboxToggle: boolean;
  /** Open internal wikilinks, markdown links, external URLs, and tags with a single left-click. */
  singleClickLinks: boolean;
  /** Hide edit-only affordances (edit-block buttons, table add/drag handles, cursor, active line). */
  hideEditControls: boolean;
  /** Keep editor line numbers visible in Live Reading mode (when enabled in Obsidian). */
  showLineNumbers: boolean;
  /** Report reading mode to Markdown editing toolbar plugins and hide their toolbars in Live Reading. */
  hideEditingTools: boolean;
  /** Prevent editing the inline note title while in Live Reading mode. */
  lockInlineTitle: boolean;
  /** Show a clickable Live Reading badge in the status bar. */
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

export class LiveReadingSettingTab extends PluginSettingTab {
  plugin: LiveReadingPlugin;

  constructor(app: App, plugin: LiveReadingPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Take over native reading view")
      .setDesc(
        "Intercept the reading view button and Ctrl/Cmd+E shortcut to enter Live Reading instead of the separate HTML reading view. You can still use the 'Open in native reading view' command anytime."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.takeOverNativeToggle)
          .onChange(async (value) => {
            this.plugin.settings.takeOverNativeToggle = value;
            await this.plugin.saveSettings();
          })
      );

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

    new Setting(containerEl)
      .setName("Allow toggling task checkboxes")
      .setDesc(
        "Allow clicking task list checkboxes (- [ ] / - [x]) to check or uncheck them while keeping everything else strictly read-only."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.allowCheckboxToggle)
          .onChange(async (value) => {
            this.plugin.settings.allowCheckboxToggle = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName("Single-click to open links")
      .setDesc(
        "Open internal wikilinks, Markdown links, external URLs, and tags with a single left-click (Ctrl/Cmd+Click or middle-click opens in a new tab)."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.singleClickLinks)
          .onChange(async (value) => {
            this.plugin.settings.singleClickLinks = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName("Hide edit-only controls")
      .setDesc(
        "Hide block edit buttons (</>), table row/column add and drag handles, and the '+ Add property' button while in reading mode."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideEditControls)
          .onChange(async (value) => {
            this.plugin.settings.hideEditControls = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName("Show line numbers")
      .setDesc(
        "Keep editor line numbers visible while in reading mode (when enabled in Obsidian's editor settings). Turn off to hide line numbers like native reading view."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showLineNumbers)
          .onChange(async (value) => {
            this.plugin.settings.showLineNumbers = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName("Hide Markdown editing tools")
      .setDesc(
        "Report reading mode to Markdown editing plugins (such as Editing Toolbar or cMenu) and hide their editing toolbars while in reading mode."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideEditingTools)
          .onChange(async (value) => {
            this.plugin.settings.hideEditingTools = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews(true);
          })
      );

    new Setting(containerEl)
      .setName("Lock inline title")
      .setDesc(
        "Make the inline note title at the top of the editor non-editable while in reading mode."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.lockInlineTitle)
          .onChange(async (value) => {
            this.plugin.settings.lockInlineTitle = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllViews();
          })
      );

    new Setting(containerEl)
      .setName("Show status bar indicator")
      .setDesc(
        "Display a clickable indicator in the status bar while reading a note."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showStatusBadge)
          .onChange(async (value) => {
            this.plugin.settings.showStatusBadge = value;
            await this.plugin.saveSettings();
            this.plugin.updateStatusBar();
          })
      );
  }
}
