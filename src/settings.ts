import { App, PluginSettingTab, Setting } from "obsidian";
import type LiveReadingPlugin from "./main";

export type ReadingScope = "tab" | "global";

export interface LiveReadingSettings {
  /** Take over Obsidian's native Reading Mode toggle (Ctrl+E & top-right button). */
  takeOverNativeToggle: boolean;
  /** Whether toggling Reading Mode affects only the active tab (Obsidian) or all tabs (Morz). */
  scope: ReadingScope;
  /** Allow toggling task list checkboxes (- [ ] / - [x]) while in Live Reading mode. */
  allowCheckboxToggle: boolean;
  /** Open internal wikilinks, markdown links, external URLs, and tags with a single left-click. */
  singleClickLinks: boolean;
  /** Hide edit-only affordances (edit-block buttons, table add/drag handles, cursor, active line). */
  hideEditControls: boolean;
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

    containerEl.createEl("h2", { text: "Live Reading" });
    containerEl.createEl("p", {
      text: "Render Reading Mode using the exact same Live Preview engine — zero layout shift, read-only browsing without revealing Markdown syntax.",
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("Take over native Reading Mode")
      .setDesc(
        "Intercept Obsidian's Reading Mode button and Ctrl/Cmd+E shortcut to enter Live Reading instead of the separate HTML Reading View. You can still use the command 'Open in native Reading View' anytime."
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
      .setName("Reading Mode scope")
      .setDesc(
        "Choose whether toggling Live Reading applies only to the current tab (Obsidian default) or all open Markdown tabs at once (Morz style)."
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("tab", "Current tab only (Obsidian style)")
          .addOption("global", "All Markdown tabs (Morz style)")
          .setValue(this.plugin.settings.scope)
          .onChange(async (value) => {
            this.plugin.settings.scope = value as ReadingScope;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Allow toggling task checkboxes")
      .setDesc(
        "Allow clicking task list checkboxes (- [ ] / - [x]) to check/uncheck them while keeping everything else strictly read-only."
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
        "Hide block edit buttons (</>), table row/column add & drag handles, and the '+ Add property' button while in Live Reading mode."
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
      .setName("Lock inline title")
      .setDesc(
        "Make the inline note title at the top of the editor non-editable while in Live Reading mode."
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
        "Display a clickable Live Reading badge in the status bar when reading a note."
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
