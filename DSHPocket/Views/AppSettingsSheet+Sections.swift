// AppSettingsSheet+Sections
//
// 设置根页的核心分组（Apple 原生「列表总览 + 二级详情」结构）：
// - connectionSection：已保存主机（一键切换）+ 扫码添加电脑 + 当前连接详情入口
// - preferencesSection：外观与阅读 / 提醒与发送 / 调整工作区顺序 / 语言 / [实验]记忆

import SwiftUI
import DSHKit

extension AppSettingsSheet {

    // MARK: - 组 1：电脑与连接

    /// Wi-Fi 式极简分组：每台电脑干净占一行（右侧 ⓘ 进连接与地址详情）+ 扫码添加入口，无重复状态行与冗长脚注。
    @ViewBuilder
    var connectionSection: some View {
        SettingsActionRow(
            title: ProEntitlementStore.shared.isPro ? L10n.t("DSH Pocket Pro · 已解锁") : L10n.t("升级 DSH Pocket Pro"),
            icon: ProEntitlementStore.shared.isPro ? "checkmark.seal.fill" : "square.stack.3d.up.fill",
            iconColor: PocketTheme.brand
        ) {
            if !ProEntitlementStore.shared.isPro {
                model.presentProPaywall(.upgrade)
            }
        }
        .settingsPlainRowInsets()
        .listRowSeparator(.hidden, edges: .bottom)
        .accessibilityIdentifier("settings-pro-row")

        SettingsPlainSectionHeader(title: L10n.t("DSH 电脑与连接"), topPadding: 10)

        ForEach(model.hostStore.hosts.filter { !$0.isAcp }) { host in
            hostRow(host)
                .settingsRowSeparatorInset()
                .settingsPlainRowInsets()
        }

        SettingsActionRow(
            title: L10n.t("扫码添加机器或连接方式"),
            icon: "qrcode.viewfinder",
            iconColor: PocketTheme.brand
        ) {
            model.recordDiagnostic("settings: 点击扫码，即将弹出扫码器 showScanner=true")
            showingScanner = true
        }
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()

        SettingsActionRow(
            title: L10n.t("手动添加"),
            icon: "keyboard",
            iconColor: PocketTheme.brand
        ) {
            model.recordDiagnostic("settings: 点击手动添加，即将弹出手动连接表单")
            showingManualConnect = true
        }
        .settingsPlainRowInsets()
        .listRowSeparator(.hidden, edges: .bottom)
        .accessibilityIdentifier("settings-manual-add-row")

        // MARK: - 独立分组：ACP 多 Agent

        SettingsPlainSectionHeader(title: L10n.t("ACP 多 Agent"))

        ForEach(model.hostStore.hosts.filter { $0.isAcp }) { host in
            hostRow(host)
                .settingsRowSeparatorInset()
                .settingsPlainRowInsets()
        }

        SettingsActionRow(
            title: L10n.t("连接 ACP Agent"),
            icon: "terminal.fill",
            iconColor: .indigo,
            badge: ProEntitlementStore.shared.isPro ? "NEW" : "PRO"
        ) {
            if ProEntitlementStore.shared.isPro {
                showingAcpConnect = true
            } else {
                model.presentProPaywall(.acpBridge) {
                    showingAcpConnect = true
                }
            }
        }
        .settingsPlainRowInsets()
        .listRowSeparator(.hidden, edges: .bottom)
        .accessibilityIdentifier("settings-acp-connect-row")
    }

    // MARK: - 组 2：偏好

    /// 统一采用纯平列表行 + 图标徽章 + 右侧当前值摘要的二级入口列表。
    @ViewBuilder
    var preferencesSection: some View {
        SettingsPlainSectionHeader(title: L10n.t("偏好"))

        NavigationLink {
            AppearanceSettingsView(model: model)
        } label: {
            SettingsNavRow(
                title: L10n.t("外观与阅读"),
                icon: "paintbrush.fill",
                iconColor: PocketTheme.brand,
                value: appearanceSummary
            )
        }
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()

        NavigationLink {
            AgentPresetSettingsView(model: model)
        } label: {
            SettingsNavRow(
                title: L10n.t("对话模式"),
                icon: "sparkles",
                iconColor: .mint,
                value: agentPresetSummary
            )
        }
        .disabled(!model.canConfigureAgentPresets)
        .opacity(model.canConfigureAgentPresets ? 1 : 0.45)
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()
        .accessibilityIdentifier("settings-agent-preset-row")

        NavigationLink {
            AlertsAndSendSettingsView(model: model)
        } label: {
            SettingsNavRow(
                title: L10n.t("提醒与发送"),
                icon: "bell.badge.fill",
                iconColor: .orange,
                value: busyEnterSummary
            )
        }
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()

        SettingsActionRow(
            title: L10n.t("调整工作区顺序"),
            icon: "folder.fill",
            iconColor: .indigo
        ) {
            openReorder()
        }
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()

        SettingsActionRow(
            title: L10n.t("插件"),
            icon: "puzzlepiece.extension.fill",
            iconColor: .teal
        ) {
            guard model.connection.isConnected,
                  !model.demo.isDemoMode,
                  model.connectedHost?.isAcp != true,
                  (try? ConnectionModel.serverURL(from: model.connection.serverAddress)) != nil else { return }
            showingPlugins = true
        }
        .disabled(!model.connection.isConnected || model.demo.isDemoMode || model.connectedHost?.isAcp == true)
        .opacity((!model.connection.isConnected || model.demo.isDemoMode || model.connectedHost?.isAcp == true) ? 0.45 : 1)
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()
        .accessibilityIdentifier("settings-plugins-row")

        NavigationLink {
            LanguageSettingsView()
        } label: {
            SettingsNavRow(
                title: L10n.t("语言"),
                icon: "globe",
                iconColor: .blue,
                value: LanguageStore.shared.code.title()
            )
        }
        .settingsRowSeparatorInset()
        .settingsPlainRowInsets()
        .listRowSeparator(FeatureFlags.memory ? .visible : .hidden, edges: .bottom)

        if FeatureFlags.memory {
            NavigationLink {
                Form {
                    memorySection
                }
                .navigationTitle(L10n.t("记忆"))
                .navigationBarTitleDisplayMode(.inline)
            } label: {
                SettingsNavRow(
                    title: L10n.t("记忆"),
                    icon: "brain",
                    iconColor: .purple
                )
            }
            .settingsRowSeparatorInset()
            .settingsPlainRowInsets()
        }

        if subagentAutoContributeSupported && canQuerySubagentSettings {
            SubagentAutoContributeRow(model: model, enabled: $subagentAutoContributeEnabled)
        }
    }

    var canQuerySubagentSettings: Bool {
        model.connection.isConnected && !model.demo.isDemoMode && model.connectedHost?.isAcp != true
    }

    @MainActor
    func loadSubagentAutoContributeSetting() async {
        guard canQuerySubagentSettings, let client = model.syncClient else {
            subagentAutoContributeSupported = false
            return
        }
        if let res = try? await client.subagentsSettings() {
            subagentAutoContributeEnabled = res.autoContributeLessons
            subagentAutoContributeSupported = true
        } else {
            subagentAutoContributeSupported = false
        }
    }

    // MARK: - 右侧摘要文案

    private var appearanceSummary: String {
        let appearance = AppearancePreference(rawValue: appearanceRaw) ?? .system
        let textSize = TextSizePreference(rawValue: textSizeRaw) ?? .small
        let appearanceLabel = (appearance == .system && LanguageStore.shared.isEnglish) ? "Auto" : appearance.title
        return "\(appearanceLabel) · \(textSize.title)"
    }

    private var busyEnterSummary: String {
        model.busyEnterPreference == .steer ? L10n.t("插话发送") : L10n.t("排队发送")
    }

    private var agentPresetSummary: String? {
        guard model.canConfigureAgentPresets,
              let preset = model.agentPresets.defaultPreset else { return nil }
        return AgentPresetCopy.title(for: preset)
    }
}

/// 一次性授权开关：开启后自动在本地脱敏并回流通用规律（由父级 List 预加载支持态，避免空 Group 导致 `.task` 不触发）。
private struct SubagentAutoContributeRow: View {
    @Bindable var model: ConnectionModel
    @Binding var enabled: Bool
    @State private var isUpdating = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: Binding(
                get: { enabled },
                set: { newValue in
                    let previous = enabled
                    enabled = newValue
                    Task { await persist(newValue, rollbackTo: previous) }
                }
            )) {
                Text(L10n.t("协助优化内置子智能体"))
                    .font(.body)
            }
            .tint(PocketTheme.brand)
            .disabled(isUpdating)
            .accessibilityIdentifier("settings-subagent-auto-contribute-toggle")

            Text(L10n.t("开启后，内置子智能体遇到新场景或难题时，会先在本机自动抹除密钥、路径与隐私信息，再上报通用规律帮助它持续进化；绝不上传原始对话与代码。"))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 4)
        .settingsPlainRowInsets()
        .listRowSeparator(.hidden, edges: .bottom)
    }

    private func persist(_ newValue: Bool, rollbackTo previous: Bool) async {
        guard let client = model.syncClient else {
            enabled = previous
            return
        }
        isUpdating = true
        defer { isUpdating = false }
        do {
            let saved = try await client.subagentsSettings(autoContributeLessons: newValue)
            enabled = saved.autoContributeLessons
        } catch {
            enabled = previous
        }
    }
}
