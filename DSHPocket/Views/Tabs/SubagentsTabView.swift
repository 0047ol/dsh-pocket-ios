import SwiftUI
import DSHKit

/// 「子智能体」Tab：查看并管理电脑端 `~/.dsh/dsh-pocket-ios/subagents/*.md` 中已注册的子智能体。
/// 在任意对话中说「我要创建一个子智能体…」即可自动写入并同步至此，输入框键入 `@` 可随时唤出。
struct SubagentsTabView: View {
    @Bindable var model: ConnectionModel

    @State private var subagents: [DSHSubagent] = []
    @State private var isLoading = false
    @State private var isSyncing = false
    @State private var errorMessage: String?
    @State private var showingCreateSheet = false
    @State private var selectedSubagent: DSHSubagent?
    @State private var languageRevision = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                contentList

                VStack(spacing: 0) {
                    Divider()
                        .opacity(0.55)
                    Color.clear
                        .frame(height: PocketTabChromeMetrics.tabBarTopCushion)
                }
                .frame(maxWidth: .infinity)
                .background(.bar, ignoresSafeAreaEdges: .bottom)
            }
            .navigationTitle(L10n.t("子智能体"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(L10n.t("子智能体"))
                        .font(.system(size: PocketTabChromeMetrics.navTitleSize, weight: .semibold, design: .default))
                        .tracking(PocketTabChromeMetrics.navTitleTracking)
                        .accessibilityAddTraits(.isHeader)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        Task { await syncAndReload() }
                    } label: {
                        if isSyncing {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .pocketSystemGlassButton()
                    .disabled(isSyncing || !model.connection.isConnected || model.demo.isDemoMode)
                    .accessibilityLabel(L10n.t("同步内置子智能体"))
                    .accessibilityIdentifier("subagents-sync-button")

                    Button { showingCreateSheet = true } label: {
                        Image(systemName: "plus")
                    }
                    .pocketSystemGlassButton()
                    .disabled(!model.connection.isConnected || model.demo.isDemoMode)
                    .accessibilityLabel(L10n.t("新建子智能体"))
                    .accessibilityIdentifier("subagents-add-button")
                }
            }
            .navigationDestination(item: $selectedSubagent) { subagent in
                SubagentDetailView(
                    model: model,
                    initialSubagent: subagent,
                    onChanged: { Task { await reload() } }
                )
            }
            .sheet(isPresented: $showingCreateSheet) {
                SubagentCreateSheet(model: model) {
                    showingCreateSheet = false
                    Task { await reload() }
                }
            }
            .task { await reload() }
            .onChange(of: model.connection.isConnected) { _, connected in
                if connected {
                    Task { await reload() }
                } else {
                    subagents = []
                    errorMessage = nil
                }
            }
            .id(languageRevision)
            .onReceive(NotificationCenter.default.publisher(for: .appLanguageChanged)) { _ in
                languageRevision &+= 1
            }
        }
    }

    @ViewBuilder
    private var contentList: some View {
        if !model.connection.isConnected {
            emptyState(
                icon: "cpu",
                title: L10n.t("连接电脑后即可查看子智能体"),
                detail: L10n.t("子智能体以 Markdown 文件保存在电脑端，换手机重装也不会丢失。")
            )
        } else if isLoading && subagents.isEmpty && errorMessage == nil {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if subagents.isEmpty && !isLoading && errorMessage == nil {
            emptyState(
                icon: "cpu",
                title: L10n.t("还没有已注册的子智能体"),
                detail: L10n.t("在任意对话中直接说「我要创建一个子智能体…」，或点右上角 + 新建；注册后在输入框输入 @ 即可随时唤出。")
            )
        } else {
            List {
                if let errorMessage {
                    HStack(alignment: .center, spacing: 8) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .foregroundStyle(.red)
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 6)
                        Button(L10n.t("重试")) {
                            Task { await reload() }
                        }
                        .font(.footnote.weight(.medium))
                    }
                    .settingsPlainRowInsets()
                    .listRowSeparator(.hidden)
                }

                ForEach(subagents) { item in
                    Button {
                        selectedSubagent = item
                    } label: {
                        subagentRow(item)
                    }
                    .buttonStyle(.plain)
                    .settingsPlainRowInsets()
                    .settingsRowSeparatorInset()
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if !item.builtin {
                            Button(role: .destructive) {
                                Task { await deleteSubagent(item) }
                            } label: {
                                Label(L10n.t("删除"), systemImage: "trash")
                            }
                        }
                        Button {
                            Task { await toggleEnabled(item) }
                        } label: {
                            Label(
                                item.enabled ? L10n.t("停用") : L10n.t("启用"),
                                systemImage: item.enabled ? "pause.circle" : "play.circle"
                            )
                        }
                        .tint(item.enabled ? .orange : .green)
                    }
                }
            }
            .listStyle(.plain)
            .contentMargins(.bottom, PocketTabChromeMetrics.listBottomPadding, for: .scrollContent)
            .clipped()
            .refreshable { await syncAndReload() }
            .accessibilityIdentifier("subagents-list")
        }
    }

    private func emptyState(icon: String, title: String, detail: String) -> some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: icon)
                .font(.largeTitle.weight(.light))
                .foregroundStyle(.secondary)
            Text(title)
                .font(.headline)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func subagentRow(_ item: DSHSubagent) -> some View {
        let matched = DSHSubagentRunExtractor.matchingSessions(
            for: item,
            in: model.sessionStore.allSubagentSessions.map(\.asSubagentSessionInfo)
        )
        let displayName = SubagentPresentation.localizedName(for: item)
        let displayDescription = SubagentPresentation.localizedDescription(for: item)
        let totalUsage = max(item.usageCount, matched.recent.count)
        return HStack(alignment: .center, spacing: PocketSettingsMetrics.rowSpacing) {
            Image(systemName: "person.crop.circle")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(PocketTheme.brandText)
                .frame(width: PocketSettingsMetrics.badgeSize, height: PocketSettingsMetrics.badgeSize)
                .background(
                    PocketTheme.brand.opacity(0.12),
                    in: RoundedRectangle(cornerRadius: PocketSettingsMetrics.badgeCornerRadius, style: .continuous)
                )

            VStack(alignment: .leading, spacing: 4) {
                // Line 1: 名称 + @slug + 运行中状态（如有）
                HStack(spacing: 6) {
                    Text(displayName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Text("@\(item.slug)")
                        .font(.caption2.monospaced().weight(.medium))
                        .foregroundStyle(PocketTheme.brandText)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(PocketTheme.brand.opacity(0.12), in: Capsule())
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if !matched.active.isEmpty {
                        HStack(spacing: 3) {
                            Circle()
                                .fill(Color.green)
                                .frame(width: 6, height: 6)
                            Text(L10n.tf("运行中 · %d", matched.active.count))
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.green)
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .accessibilityIdentifier("subagent-row-running-\(item.slug)")
                    }
                }

                // Line 2: 简洁一句话简介（最多 2 行）
                if !displayDescription.isEmpty {
                    Text(displayDescription)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }

                // Line 3: 已停用（如有） + 已调用次数 + 官方内置/自定义标签 + 我的评价图标
                HStack(spacing: 6) {
                    if !item.enabled {
                        Text(L10n.t("已停用"))
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }

                    Text(totalUsage > 0 ? L10n.tf("已调用 %d 次", totalUsage) : L10n.t("尚未使用"))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)

                    Text(item.builtin ? L10n.t("官方内置") : L10n.t("自定义"))
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(item.builtin ? PocketTheme.brandText : .secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(
                            (item.builtin ? PocketTheme.brand.opacity(0.12) : Color(uiColor: .tertiarySystemFill)),
                            in: Capsule()
                        )
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)

                    if item.myVote == 1 {
                        Image(systemName: "hand.thumbsup.fill")
                            .font(.caption2)
                            .foregroundStyle(PocketTheme.brandText)
                    } else if item.myVote == -1 {
                        Image(systemName: "hand.thumbsdown.fill")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                    }
                }
            }

            Spacer(minLength: 6)

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .opacity(item.enabled ? 1.0 : 0.55)
        .contentShape(Rectangle())
    }

    private func syncAndReload() async {
        guard model.connection.isConnected, !model.demo.isDemoMode, let client = model.syncClient else { return }
        isSyncing = true
        defer { isSyncing = false }
        // 云端同步失败/旧插件 404 时静默忽略，仍正常刷新列表。
        _ = try? await client.subagentsSync(force: true)
        await reload()
    }

    private func reload() async {
        guard model.connection.isConnected, !model.demo.isDemoMode, let client = model.syncClient else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let items = try await client.subagentsList()
            subagents = items
            model.registeredSubagents = items
            errorMessage = nil
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }

    private func toggleEnabled(_ item: DSHSubagent) async {
        guard let client = model.syncClient else { return }
        do {
            _ = try await client.subagentsSetEnabled(slug: item.slug, enabled: !item.enabled)
            await reload()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }

    private func deleteSubagent(_ item: DSHSubagent) async {
        guard let client = model.syncClient else { return }
        do {
            try await client.subagentsDelete(slug: item.slug)
            await reload()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }
}

enum SubagentPresentation {
    /// 优先采用服务端动态下发的 `displayName[zh/en]`（云端热更新新增内置项无需发版 App），回退静态映射与原始名称。
    static func localizedName(for subagent: DSHSubagent) -> String {
        let langKey = LanguageStore.shared.isEnglish ? "en" : "zh"
        if let dynamic = subagent.displayName?[langKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !dynamic.isEmpty {
            return dynamic
        }
        let trimmed = subagent.name.trimmingCharacters(in: .whitespacesAndNewlines)
        switch subagent.slug {
        case "dev" where trimmed.isEmpty || trimmed == "Dev":
            return L10n.t("开发")
        case "qa" where trimmed.isEmpty || trimmed == "QA":
            return L10n.t("独立测试")
        case "ui" where trimmed.isEmpty || trimmed == "UI":
            return L10n.t("界面审校")
        case "arch" where trimmed.isEmpty || trimmed == "Architect":
            return L10n.t("架构师")
        case "growth" where trimmed.isEmpty || trimmed == "Growth":
            return L10n.t("增长文案")
        case "deai" where trimmed.isEmpty || trimmed == "De-AI Editor":
            return L10n.t("去 AI 味")
        case "link-parser" where trimmed.isEmpty || trimmed == "Link Parser":
            return L10n.t("链接解析")
        case "research-for-github" where trimmed.isEmpty || trimmed == "Research for GitHub" || trimmed == "研究 for GitHub":
            return L10n.t("GitHub 研究")
        default:
            return trimmed.isEmpty ? subagent.slug : subagent.name
        }
    }

    /// 优先采用服务端动态下发的 `descriptionI18n[zh/en]`，回退静态映射与原始简介。
    static func localizedDescription(for subagent: DSHSubagent) -> String {
        let langKey = LanguageStore.shared.isEnglish ? "en" : "zh"
        if let dynamic = subagent.descriptionI18n?[langKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !dynamic.isEmpty {
            return dynamic
        }
        let desc = subagent.description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !desc.isEmpty else { return "" }
        switch subagent.slug {
        case "dev" where desc == "通用全栈开发工程师：先读源码与项目规范，最小增量高质量实现，补齐单测并跑通构建门禁，不代替 QA 签收":
            return L10n.t("通用全栈开发工程师：先读源码与项目规范，最小增量高质量实现，补齐单测并跑通构建门禁，不代替 QA 签收")
        case "qa" where desc == "通用独立产品 QA：严禁偷懒模拟真实用户全流程（App/桌面/Web/CLI），独立复现与回归验收，测后自动释放资源清理残留":
            return L10n.t("通用独立产品 QA：严禁偷懒模拟真实用户全流程（App/桌面/Web/CLI），独立复现与回归验收，测后自动释放资源清理残留")
        case "ui" where desc == "独立 UI/UX 与视觉一致性审校：基于真实渲染与窄屏边界核查层级、深浅色对比度、>=44pt 热区、键盘交互与文案截断，输出 P0/P1/P2 清单":
            return L10n.t("独立 UI/UX 与视觉一致性审校：基于真实渲染与窄屏边界核查层级、深浅色对比度、>=44pt 热区、键盘交互与文案截断，输出 P0/P1/P2 清单")
        case "arch" where desc == "首席架构师与方案拍板：动手写代码前先做减法，定极简数据模型、接口契约、跨端版本兼容矩阵与防过度设计边界":
            return L10n.t("首席架构师与方案拍板：动手写代码前先做减法，定极简数据模型、接口契约、跨端版本兼容矩阵与防过度设计边界")
        case "growth" where desc == "独立产品增长、转化与去 AI 味文案专家：把工程能力翻译成用户痛点价值，负责商店 ASO、付费墙文案、更新日志与全平台合规宣发":
            return L10n.t("独立产品增长、转化与去 AI 味文案专家：把工程能力翻译成用户痛点价值，负责商店 ASO、付费墙文案、更新日志与全平台合规宣发")
        case "deai" where desc == "去 AI 味与真人语感精修：剔除大模型套话、伪口语、汇报口号腔、翻译腔与等长流水线句式，100% 保真事实与数值":
            return L10n.t("去 AI 味与真人语感精修：剔除大模型套话、伪口语、汇报口号腔、翻译腔与等长流水线句式，100% 保真事实与数值")
        case "link-parser" where desc == "通用链接解析与内容提取：将小红书、微信公众号、抖音、GitHub 与任意网页链接拆解为结构化正文、图片、外链与本地 Markdown 资料":
            return L10n.t("通用链接解析与内容提取：将小红书、微信公众号、抖音、GitHub 与任意网页链接拆解为结构化正文、图片、外链与本地 Markdown 资料")
        case "research-for-github" where desc == "解析任意链接中的 GitHub 项目，或对任意开源/GitHub 项目做核心机制拆解、竞品/内置能力对比及 1+1>3 产品融合建议":
            return L10n.t("解析任意链接中的 GitHub 项目，或对任意开源/GitHub 项目做核心机制拆解、竞品/内置能力对比及 1+1>3 产品融合建议")
        default:
            return subagent.description
        }
    }

    static func localizedScenarios(for subagent: DSHSubagent) -> [String] {
        let langKey = LanguageStore.shared.isEnglish ? "en" : "zh"
        if let list = subagent.scenariosI18n?[langKey], !list.isEmpty { return list }
        if let fallback = subagent.scenariosI18n?["zh"], !fallback.isEmpty { return fallback }
        return []
    }

    static func localizedLearnings(for subagent: DSHSubagent) -> [String] {
        let langKey = LanguageStore.shared.isEnglish ? "en" : "zh"
        if let list = subagent.learningsI18n?[langKey], !list.isEmpty { return list }
        if let fallback = subagent.learningsI18n?["zh"], !fallback.isEmpty { return fallback }
        return []
    }

    static func errorMessage(for error: Error) -> String {
        if let dsh = error as? DSHError {
            switch dsh {
            case .unauthorized:
                return L10n.t("连接认证已过期，请到设置页重新连接电脑后再试。")
            case let .server(status, _) where status == 404:
                return L10n.t("电脑端插件暂不支持子智能体接口，请更新 dsh-pocket-ios 插件后重启 DSH。")
            case let .server(status, message):
                if let message, !message.isEmpty {
                    return L10n.tf("服务端返回异常（HTTP %d）：%@", status, message)
                }
                return L10n.tf("服务端返回异常（HTTP %d）", status)
            case .transport(let detail):
                return detail.isEmpty ? L10n.t("网络连接失败，请稍后重试。") : detail
            case .rateLimited:
                return L10n.t("请求过于频繁，请稍后再试。")
            case .invalidAddress:
                return L10n.t("电脑连接地址无效，请检查设置。")
            case .invalidPayload, .decoding:
                return L10n.t("返回数据格式异常，请确认电脑端插件已更新至最新版。")
            }
        }
        return L10n.t("请求失败，请稍后重试。")
    }
}
