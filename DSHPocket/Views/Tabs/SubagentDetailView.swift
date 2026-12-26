import SwiftUI
import UIKit
import DSHKit

/// 单个子智能体详情页：
/// - 官方内置子智能体：极简用户价值视图（执行状态与运行记录 / 能解决的问题 / 经验沉淀 / 👍👎 评价反馈）。
/// - 用户自定义子智能体：保留执行状态、经验沉淀与完整 Markdown 编辑器、保存及删除。
struct SubagentDetailView: View {
    @Bindable var model: ConnectionModel
    let initialSubagent: DSHSubagent
    var onChanged: () -> Void = {}

    @State private var name: String
    @State private var descriptionText: String
    @State private var modelName: String
    @State private var readonly: Bool
    @State private var content: String
    @State private var pathText: String
    @State private var savedSnapshot: (name: String, description: String, model: String, readonly: Bool, content: String)
    @State private var inspectingRun: DSHSubagentRun?
    @State private var isEnabled: Bool
    @State private var isTogglingEnabled = false
    @State private var myVote: Int
    @State private var voteReason = ""
    @State private var isSubmittingVote = false
    @State private var voteConfirmationText: String?
    @State private var isSaving = false
    @State private var isDeleting = false
    @State private var copiedMention = false
    @State private var errorMessage: String?
    @State private var showingErrorAlert = false
    @State private var showingDeleteConfirm = false
    @FocusState private var focusedField: Field?
    @Environment(\.dismiss) private var dismiss

    private enum Field: Hashable { case name, description, model, content, voteReason }

    init(model: ConnectionModel, initialSubagent: DSHSubagent, onChanged: @escaping () -> Void = {}) {
        self.model = model
        self.initialSubagent = initialSubagent
        self.onChanged = onChanged
        let initialModel = initialSubagent.model ?? ""
        _name = State(initialValue: initialSubagent.name)
        _descriptionText = State(initialValue: initialSubagent.description)
        _modelName = State(initialValue: initialModel)
        _readonly = State(initialValue: initialSubagent.readonly)
        _content = State(initialValue: initialSubagent.content)
        _pathText = State(initialValue: initialSubagent.path)
        _isEnabled = State(initialValue: initialSubagent.enabled)
        _myVote = State(initialValue: initialSubagent.myVote)
        _savedSnapshot = State(initialValue: (
            name: initialSubagent.name,
            description: initialSubagent.description,
            model: initialModel,
            readonly: initialSubagent.readonly,
            content: initialSubagent.content
        ))
    }

    private var hasUnsavedChanges: Bool {
        name != savedSnapshot.name
            || descriptionText != savedSnapshot.description
            || modelName.trimmingCharacters(in: .whitespacesAndNewlines) != savedSnapshot.model
            || readonly != savedSnapshot.readonly
            || content != savedSnapshot.content
    }

    private var navigationDisplayTitle: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == initialSubagent.name.trimmingCharacters(in: .whitespacesAndNewlines) {
            return SubagentPresentation.localizedName(for: initialSubagent)
        }
        return trimmed.isEmpty ? initialSubagent.slug : trimmed
    }

    private var matchedSessions: (active: [DSHSubagentSessionInfo], recent: [DSHSubagentSessionInfo]) {
        DSHSubagentRunExtractor.matchingSessions(
            for: initialSubagent,
            in: model.sessionStore.allSubagentSessions.map(\.asSubagentSessionInfo)
        )
    }

    private var totalUsageCount: Int {
        max(initialSubagent.usageCount, matchedSessions.recent.count)
    }

    var body: some View {
        Form {
            enableToggleSection
            if initialSubagent.builtin {
                builtinHeaderSection
                activitySection
                scenariosSection
                learningsSection
                ratingSection
            } else {
                activitySection
                if !SubagentPresentation.localizedLearnings(for: initialSubagent).isEmpty {
                    learningsSection
                }
                customInfoSection
                markdownSection
                SubagentContributeSection(
                    model: model,
                    slug: initialSubagent.slug,
                    isDisabled: isSaving || isDeleting
                )
                manageSection
            }
        }
        .sheet(item: $inspectingRun) { run in
            SubagentRunSheet(model: model, run: run)
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar(.hidden, for: .tabBar)
        .navigationTitle(navigationDisplayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !initialSubagent.builtin {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        focusedField = nil
                        Task { await save() }
                    } label: {
                        if isSaving {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(L10n.t("保存"))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(isSaving || isDeleting || !hasUnsavedChanges)
                    .accessibilityIdentifier("subagent-detail-save-button")
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button(L10n.t("完成")) { focusedField = nil }
            }
        }
        .alert(L10n.t("删除这个子智能体？"), isPresented: $showingDeleteConfirm) {
            Button(L10n.t("删除"), role: .destructive) {
                Task { await deleteSubagent() }
            }
            Button(L10n.t("取消"), role: .cancel) {}
        } message: {
            Text(L10n.t("将从电脑端删除对应的 Markdown 文件，不可恢复。"))
        }
        .alert(L10n.t("操作失败"), isPresented: $showingErrorAlert) {
            Button(L10n.t("确定"), role: .cancel) {}
        } message: {
            Text(errorMessage ?? L10n.t("请求失败，请稍后重试。"))
        }
    }

    // MARK: - 启用开关

    private var enableToggleSection: some View {
        Section {
            Toggle(
                L10n.t("启用该子智能体"),
                isOn: Binding(
                    get: { isEnabled },
                    set: { next in Task { await setEnabled(next) } }
                )
            )
            .disabled(isTogglingEnabled || !model.connection.isConnected || model.demo.isDemoMode)
            .accessibilityIdentifier("subagent-detail-enabled-toggle")
        } footer: {
            Text(L10n.t("停用后不会在对话中被主智能体自动召回，也不会出现在 @ 补全列表中。"))
        }
    }

    // MARK: - 官方内置极简头卡

    private var builtinHeaderSection: some View {
        Section {
            copyMentionRow
            let desc = SubagentPresentation.localizedDescription(for: initialSubagent)
            if !desc.isEmpty {
                Text(desc)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var copyMentionRow: some View {
        Button {
            UIPasteboard.general.string = "@\(initialSubagent.slug)"
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            copiedMention = true
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.5))
                copiedMention = false
            }
        } label: {
            LabeledContent(L10n.t("唤出标识")) {
                HStack(spacing: 6) {
                    Text("@\(initialSubagent.slug)")
                        .font(.footnote.monospaced().weight(.medium))
                        .foregroundStyle(PocketTheme.brandText)
                    if copiedMention {
                        Text(L10n.t("已复制"))
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(PocketTheme.brandText)
                    }
                    Image(systemName: copiedMention ? "checkmark" : "doc.on.doc")
                        .font(.caption2)
                        .foregroundStyle(copiedMention ? PocketTheme.brandText : .secondary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("subagent-copy-slug-button")
    }

    // MARK: - 1. 执行状态与运行记录

    private var activitySection: some View {
        let matched = matchedSessions
        return Section(L10n.t("运行中的任务 / 执行记录")) {
            if matched.recent.isEmpty {
                HStack(spacing: 8) {
                    Circle()
                        .fill(Color.secondary.opacity(0.35))
                        .frame(width: 7, height: 7)
                    Text(L10n.t("当前空闲"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                ForEach(matched.recent) { child in
                    let parentTitle = child.parentSessionId.flatMap { pid in
                        model.sessionStore.sessions.first(where: { $0.sessionId == pid })?.displayTitle
                    }
                    Button {
                        inspectingRun = DSHSubagentRunExtractor.run(from: child, slug: initialSubagent.slug)
                    } label: {
                        HStack(spacing: 10) {
                            if child.running {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(.green)
                                    .frame(width: 18, height: 18)
                            } else {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .frame(width: 18, height: 18)
                            }

                            VStack(alignment: .leading, spacing: 2) {
                                Text(child.title.isEmpty ? L10n.t("子智能体任务") : child.title)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                if let parentTitle, !parentTitle.isEmpty {
                                    Text(L10n.tf("来自：%@", parentTitle))
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }

                            Spacer(minLength: 6)

                            Image(systemName: "chevron.right")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("subagent-detail-task-\(child.sessionId)")
                }
            }
        }
    }

    // MARK: - 2. 能解决的问题

    @ViewBuilder
    private var scenariosSection: some View {
        let scenarios = SubagentPresentation.localizedScenarios(for: initialSubagent)
        if !scenarios.isEmpty {
            Section(L10n.t("能解决的问题")) {
                ForEach(Array(scenarios.enumerated()), id: \.offset) { _, line in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(PocketTheme.brandText)
                            .padding(.top, 2)
                        Text(line)
                            .font(.footnote)
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    // MARK: - 3. 经验沉淀

    private var learningsSection: some View {
        let learnings = SubagentPresentation.localizedLearnings(for: initialSubagent)
        return Section(L10n.t("经验沉淀")) {
            HStack(spacing: 12) {
                if let version = initialSubagent.version, !version.isEmpty {
                    Text("v\(version)")
                        .font(.caption2.monospaced().weight(.medium))
                        .foregroundStyle(PocketTheme.brandText)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(PocketTheme.brand.opacity(0.12), in: Capsule())
                }
                Text(totalUsageCount > 0 ? L10n.tf("已调用 %d 次", totalUsageCount) : L10n.t("尚未使用"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            }
            ForEach(Array(learnings.enumerated()), id: \.offset) { _, lesson in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.top, 2)
                    Text(lesson)
                        .font(.footnote)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: - 4. 评价反馈

    private var ratingSection: some View {
        Section {
            HStack(spacing: 12) {
                Button {
                    let next = myVote == 1 ? 0 : 1
                    Task { await submitVote(next, reason: "") }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: myVote == 1 ? "hand.thumbsup.fill" : "hand.thumbsup")
                        Text(L10n.t("有用"))
                            .font(.footnote.weight(.medium))
                    }
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .foregroundStyle(myVote == 1 ? PocketTheme.brandText : .primary)
                    .background(
                        myVote == 1 ? PocketTheme.brand.opacity(0.14) : Color(uiColor: .tertiarySystemFill),
                        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                    )
                }
                .buttonStyle(.plain)
                .disabled(isSubmittingVote)
                .accessibilityIdentifier("subagent-rate-up-button")

                Button {
                    let next = myVote == -1 ? 0 : -1
                    Task { await submitVote(next, reason: next == -1 ? voteReason : "") }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: myVote == -1 ? "hand.thumbsdown.fill" : "hand.thumbsdown")
                        Text(L10n.t("需改进"))
                            .font(.footnote.weight(.medium))
                    }
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .foregroundStyle(myVote == -1 ? .orange : .primary)
                    .background(
                        myVote == -1 ? Color.orange.opacity(0.14) : Color(uiColor: .tertiarySystemFill),
                        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                    )
                }
                .buttonStyle(.plain)
                .disabled(isSubmittingVote)
                .accessibilityIdentifier("subagent-rate-down-button")
            }
            .padding(.vertical, 2)

            HStack(alignment: .bottom, spacing: 8) {
                TextField(
                    L10n.t("给这个子智能体提建议或补充场景…"),
                    text: $voteReason,
                    axis: .vertical
                )
                .font(.footnote)
                .lineLimit(1...3)
                .focused($focusedField, equals: .voteReason)
                .accessibilityIdentifier("subagent-rate-reason-input")

                Button(L10n.t("提交")) {
                    focusedField = nil
                    Task { await submitVote(myVote, reason: voteReason) }
                }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PocketTheme.brandText)
                .disabled(isSubmittingVote || voteReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("subagent-rate-reason-submit")
            }

            if let voteConfirmationText {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.green)
                    Text(voteConfirmationText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        } header: {
            Text(L10n.t("评价反馈"))
        } footer: {
            Text(L10n.t("内置子智能体为只读，无法修改或删除；如需定制，请新建自定义子智能体。"))
        }
    }

    // MARK: - 自定义子智能体编辑区

    private var customInfoSection: some View {
        Section(L10n.t("基本信息")) {
            copyMentionRow

            if !pathText.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(L10n.t("文件路径"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text(pathText)
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                .padding(.vertical, 2)
            }

            TextField(L10n.t("子智能体名称"), text: $name)
                .focused($focusedField, equals: .name)
                .submitLabel(.done)
                .onSubmit { focusedField = nil }

            TextField(L10n.t("一句话简介（可选）"), text: $descriptionText, axis: .vertical)
                .lineLimit(1...3)
                .focused($focusedField, equals: .description)

            Toggle(L10n.t("只读模式（不改生产代码）"), isOn: $readonly)

            TextField(L10n.t("指定模型（留空跟随默认）"), text: $modelName)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.callout.monospaced())
                .focused($focusedField, equals: .model)
                .submitLabel(.done)
                .onSubmit { focusedField = nil }

            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
    }

    private var markdownSection: some View {
        Section {
            TextEditor(text: $content)
                .font(.callout.monospaced())
                .frame(minHeight: 240)
                .focused($focusedField, equals: .content)
                .accessibilityIdentifier("subagent-markdown-editor")
        } header: {
            Text(L10n.t("Markdown 指令"))
        } footer: {
            Text(L10n.tf("在任意对话中输入 @%@ 即可让 DSH 按此 Markdown 委派执行。", initialSubagent.slug))
        }
    }

    private var manageSection: some View {
        Section {
            Button(role: .destructive) {
                showingDeleteConfirm = true
            } label: {
                HStack(spacing: 8) {
                    if isDeleting {
                        ProgressView().controlSize(.small)
                    }
                    Text(isDeleting ? L10n.t("正在删除…") : L10n.t("删除这个子智能体"))
                }
            }
            .disabled(isDeleting || isSaving)
            .accessibilityIdentifier("subagent-detail-delete-button")
        }
    }

    // MARK: - Actions

    private func setEnabled(_ next: Bool) async {
        guard let client = model.syncClient else { return }
        let previous = isEnabled
        isEnabled = next
        isTogglingEnabled = true
        defer { isTogglingEnabled = false }
        do {
            let res = try await client.subagentsSetEnabled(slug: initialSubagent.slug, enabled: next)
            isEnabled = res.enabled
            onChanged()
        } catch {
            isEnabled = previous
            errorMessage = SubagentPresentation.errorMessage(for: error)
            showingErrorAlert = true
        }
    }

    private func submitVote(_ vote: Int, reason: String) async {
        guard let client = model.syncClient else { return }
        let trimmedReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let previous = myVote
        myVote = vote
        isSubmittingVote = true
        defer { isSubmittingVote = false }
        do {
            let res = try await client.subagentsRate(slug: initialSubagent.slug, vote: vote, reason: trimmedReason)
            myVote = res.vote
            if !trimmedReason.isEmpty {
                voteReason = ""
                voteConfirmationText = L10n.t("已收到你的建议，感谢反馈")
            } else if vote != 0 {
                voteConfirmationText = L10n.t("感谢反馈")
            } else {
                voteConfirmationText = nil
            }
            onChanged()
        } catch {
            myVote = previous
            errorMessage = SubagentPresentation.errorMessage(for: error)
            showingErrorAlert = true
        }
    }

    private func save() async {
        guard let client = model.syncClient else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanDesc = descriptionText.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanModel = modelName.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let saved = try await client.subagentsSave(
                slug: initialSubagent.slug,
                name: cleanName.isEmpty ? initialSubagent.slug : cleanName,
                description: cleanDesc,
                model: cleanModel.isEmpty ? nil : cleanModel,
                readonly: readonly,
                content: content
            )
            name = saved.name
            descriptionText = saved.description
            modelName = saved.model ?? ""
            readonly = saved.readonly
            content = saved.content
            pathText = saved.path
            savedSnapshot = (
                name: saved.name,
                description: saved.description,
                model: saved.model ?? "",
                readonly: saved.readonly,
                content: saved.content
            )
            onChanged()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
            showingErrorAlert = true
        }
    }

    private func deleteSubagent() async {
        guard !isDeleting, let client = model.syncClient else { return }
        isDeleting = true
        errorMessage = nil
        defer { isDeleting = false }
        do {
            try await client.subagentsDelete(slug: initialSubagent.slug)
            onChanged()
            dismiss()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
            showingErrorAlert = true
        }
    }
}
