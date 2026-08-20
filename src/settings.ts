import { App, Notice, PluginSettingTab, Setting, type SettingDefinitionItem } from "obsidian";
import LLMWikiPlugin from "./main";
import { t } from "./i18n";
import { OpenAIProvider, OpenAIProviderError } from "./providers/OpenAIProvider";
import { LLMWikiSettings } from "./types";

export const DEFAULT_SETTINGS: LLMWikiSettings = {
  rawFolder: "raw",
  wikiFolder: "wiki",
  assetsFolder: "raw/assets",
  indexPath: "wiki/index.md",
  logPath: "wiki/log.md",
  openAIApiUrl: "https://api.openai.com/v1/chat/completions",
  openAIApiKey: "",
  openAIModel: "gpt-4.1-mini",
  autoIngestEnabled: false,
  autoIngestDebounceMs: 3000,
  autoIngestPollSeconds: 15,
  requestTimeoutMs: 900000
};

// Numeric settings stored in one unit but edited in seconds: the storage factor and whether zero
// is a valid value (the request timeout must stay > 0).
const SECONDS_SETTINGS = {
  autoIngestDebounceMs: { factor: 1000, allowZero: true },
  autoIngestPollSeconds: { factor: 1, allowZero: true },
  requestTimeoutMs: { factor: 1000, allowZero: false }
} as const;
type SecondsSettingKey = keyof typeof SECONDS_SETTINGS;

export class LLMWikiSettingTab extends PluginSettingTab {
  plugin: LLMWikiPlugin;

  constructor(app: App, plugin: LLMWikiPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName(t("settings.title")).setHeading();

    this.addTextSetting(t("settings.rawFolder.name"), t("settings.rawFolder.desc"), "rawFolder");
    this.addTextSetting(t("settings.wikiFolder.name"), t("settings.wikiFolder.desc"), "wikiFolder");
    this.addTextSetting(t("settings.assetsFolder.name"), t("settings.assetsFolder.desc"), "assetsFolder");
    this.addTextSetting(t("settings.indexPath.name"), t("settings.indexPath.desc"), "indexPath");
    this.addTextSetting(t("settings.logPath.name"), t("settings.logPath.desc"), "logPath");
    this.addTextSetting(t("settings.openAIApiUrl.name"), t("settings.openAIApiUrl.desc"), "openAIApiUrl");
    this.addTextSetting(t("settings.openAIApiKey.name"), t("settings.openAIApiKey.desc"), "openAIApiKey", true);
    this.addTextSetting(t("settings.openAIModel.name"), t("settings.openAIModel.desc"), "openAIModel");
    this.addToggleSetting(t("settings.autoIngestEnabled.name"), t("settings.autoIngestEnabled.desc"), "autoIngestEnabled");
    // Debounce and timeout are stored in ms (factor 1000) but shown in seconds; poll is stored
    // in seconds (factor 1). Timeout must be > 0; debounce and poll may be 0.
    this.addSecondsSetting("settings.autoIngestDebounce", "autoIngestDebounceMs");
    this.addSecondsSetting("settings.autoIngestPoll", "autoIngestPollSeconds");
    this.addSecondsSetting("settings.requestTimeout", "requestTimeoutMs");
    this.addOpenAIConnectionTest();
  }

  // Declarative definitions (Obsidian 1.13+): surface the settings in Obsidian's settings search.
  // display() above still renders the tab imperatively for older Obsidian versions; both write
  // through setControlValue so behavior cannot diverge.
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      { name: t("settings.rawFolder.name"), desc: t("settings.rawFolder.desc"), control: { type: "text", key: "rawFolder" } },
      { name: t("settings.wikiFolder.name"), desc: t("settings.wikiFolder.desc"), control: { type: "text", key: "wikiFolder" } },
      { name: t("settings.assetsFolder.name"), desc: t("settings.assetsFolder.desc"), control: { type: "text", key: "assetsFolder" } },
      { name: t("settings.indexPath.name"), desc: t("settings.indexPath.desc"), control: { type: "text", key: "indexPath" } },
      { name: t("settings.logPath.name"), desc: t("settings.logPath.desc"), control: { type: "text", key: "logPath" } },
      { name: t("settings.openAIApiUrl.name"), desc: t("settings.openAIApiUrl.desc"), control: { type: "text", key: "openAIApiUrl" } },
      { name: t("settings.openAIApiKey.name"), desc: t("settings.openAIApiKey.desc"), control: { type: "text", key: "openAIApiKey" } },
      { name: t("settings.openAIModel.name"), desc: t("settings.openAIModel.desc"), control: { type: "text", key: "openAIModel" } },
      { name: t("settings.autoIngestEnabled.name"), desc: t("settings.autoIngestEnabled.desc"), control: { type: "toggle", key: "autoIngestEnabled" } },
      { name: t("settings.autoIngestDebounce.name"), desc: t("settings.autoIngestDebounce.desc"), control: { type: "number", key: "autoIngestDebounceMs", min: 0 } },
      { name: t("settings.autoIngestPoll.name"), desc: t("settings.autoIngestPoll.desc"), control: { type: "number", key: "autoIngestPollSeconds", min: 0 } },
      { name: t("settings.requestTimeout.name"), desc: t("settings.requestTimeout.desc"), control: { type: "number", key: "requestTimeoutMs", min: 1 } },
      { name: t("settings.testConnection.name"), desc: t("settings.testConnection.desc"), action: () => { void this.runConnectionTest(); } }
    ];
  }

  getControlValue(key: string): unknown {
    if (key in SECONDS_SETTINGS) {
      const secondsKey = key as SecondsSettingKey;
      return Math.round(this.plugin.settings[secondsKey] / SECONDS_SETTINGS[secondsKey].factor);
    }
    return this.plugin.settings[key as keyof LLMWikiSettings];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key in SECONDS_SETTINGS) {
      const secondsKey = key as SecondsSettingKey;
      const { factor, allowZero } = SECONDS_SETTINGS[secondsKey];
      const seconds = Number(value);
      // Silently keep the stored value on invalid input, matching the imperative controls.
      if (!Number.isFinite(seconds) || seconds < 0 || (!allowZero && seconds === 0)) return;
      this.plugin.settings = { ...this.plugin.settings, [secondsKey]: Math.round(seconds * factor) };
    } else if (key === "autoIngestEnabled") {
      const enabled = Boolean(value);
      this.plugin.settings = { ...this.plugin.settings, autoIngestEnabled: enabled };
      if (enabled) this.plugin.enableAutoIngestListeners();
      else this.plugin.disableAutoIngestListeners();
    } else {
      this.plugin.settings = { ...this.plugin.settings, [key]: String(value) };
    }
    await this.plugin.saveSettings();
  }

  private async runConnectionTest(): Promise<void> {
    try {
      await new OpenAIProvider(undefined, { timeoutMs: this.plugin.settings.requestTimeoutMs }).testConnection({
        apiKey: this.plugin.settings.openAIApiKey,
        apiUrl: this.plugin.settings.openAIApiUrl,
        model: this.plugin.settings.openAIModel
      });
      new Notice(t("notice.openAIConnectionSucceeded"));
    } catch (error) {
      const message = error instanceof OpenAIProviderError && error.kind === "connection"
        ? error.message
        : error instanceof Error
          ? error.message
          : t("error.unknown");
      new Notice(t("notice.openAIConnectionFailed", { message }));
    }
  }

  private addSecondsSetting(
    labelKey: "settings.autoIngestDebounce" | "settings.autoIngestPoll" | "settings.requestTimeout",
    key: SecondsSettingKey
  ): void {
    new Setting(this.containerEl)
      .setName(t(`${labelKey}.name`))
      .setDesc(t(`${labelKey}.desc`))
      .addText((text) => {
        text.setValue(String(this.getControlValue(key)));
        text.onChange(async (value) => {
          await this.setControlValue(key, value.trim());
        });
      });
  }

  private addOpenAIConnectionTest(): void {
    new Setting(this.containerEl)
      .setName(t("settings.testConnection.name"))
      .setDesc(t("settings.testConnection.desc"))
      .addButton((button) => {
        button.setButtonText(t("settings.testConnection.name"));
        button.onClick(async () => {
          button.setDisabled(true);
          try {
            await this.runConnectionTest();
          } finally {
            button.setDisabled(false);
          }
        });
      });
  }

  private addTextSetting(
    name: string,
    desc: string,
    key: keyof LLMWikiSettings,
    secret = false
  ): void {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addText((text) => {
        text.setValue(String(this.plugin.settings[key]));
        if (secret) text.inputEl.type = "password";
        text.onChange(async (value) => {
          await this.setControlValue(key, value);
        });
      });
  }

  private addToggleSetting(name: string, desc: string, key: keyof Pick<LLMWikiSettings, "autoIngestEnabled">): void {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addToggle((toggle) => {
        toggle.setValue(Boolean(this.plugin.settings[key]));
        toggle.onChange(async (value) => {
          await this.setControlValue(key, value);
        });
      });
  }
}
