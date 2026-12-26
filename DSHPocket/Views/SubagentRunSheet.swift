import SwiftUI
import DSHKit

/// 子智能体执行详情与实时控制面板：
/// 查看 `@slug`、状态、任务指令、子会话执行过程/结果；支持一键「停止」与底部「插话引导…」输入条。
struct SubagentRunSheet: View {
    @Bindable var model: ConnectionModel
    let run: DSHSubagentRun

    @State private var childMessages: [DSHMessage] = []
    @State private var childSteps: [DSHStepEvent] = []
    @State private var isLoadingChild = false
    @State private var isStopping = false
    @State private var isSendingSteer = false
    @State private var steerDraft = ""
    @State private var statusOverride: DSHSubagentRunStatus?
    @State private var feedbackMessage: String?
    @State private var errorMessage: String?
    @FocusState private var steerFocused: Bool
    @Environment(\.dismiss) private var dismiss

    private var effectiveStatus: DSHSubagentRunStatus {
        statusOverride ?? run.status
    }

    private var canSteer: Bool {
        guard let childId = run.childSessionId, !childId.isEmpty else { return false }
        return !model.demo.isDemoMode && model.syncClient != nil
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        headerCard
                        if !run.prompt.isEmpty {
                            promptSection
                        }
                        if let feedbackMessage {
                            banner(text: feedbackMessage, isError: false)
                        }
                        if let errorMessage {
                            banner(text: errorMessage, isError: true)
                        }
                        executionSection
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                }
                .scrollDismissesKeyboard(.interactively)

                if canSteer {
                    steerBar
                }
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle("@\(run.slug)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(L10n.t("关闭")) { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if run.childSessionId != nil {
                        Button {
                            Task { await loadChildHistory() }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .disabled(isLoadingChild)
                        .accessibilityLabel(L10n.t("刷新"))
                    }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(L10n.t("完成")) { steerFocused = false }
                }
            }
            .task {
                if run.childSessionId != nil {
                    await loadChildHistory()
                }
            }
        }
    }

    private var headerCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text("@\(run.slug)")
                    .font(.caption.monospaced().weight(.semibold))
                    .foregroundStyle(PocketTheme.brandText)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(PocketTheme.brand.opacity(0.12), in: Capsule())
                    .lineLimit(1)
                    .truncationMode(.tail)

                statusPill
                    .fixedSize(horizontal: true, vertical: false)

                Spacer(minLength: 8)

                if effectiveStatus == .running, let childId = run.childSessionId, !childId.isEmpty {
                    Button(role: .destructive) {
                        Task { await stopSubagent(childSessionId: childId) }
                    } label: {
                        HStack(spacing: 4) {
                            if isStopping {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "stop.fill")
                                    .font(.caption2)
                            }
                            Text(L10n.t("停止"))
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.red.opacity(0.12), in: Capsule())
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .disabled(isStopping)
                    .accessibilityIdentifier("subagent-run-stop-button")
                }
            }

            if !run.label.isEmpty {
                Text(run.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            Color(uiColor: .secondarySystemGroupedBackground),
            in: RoundedRectangle(cornerRadius: PocketTheme.Radius.card, style: .continuous)
        )
    }

    @ViewBuilder
    private var statusPill: some View {
        HStack(spacing: 5) {
            switch effectiveStatus {
            case .running:
                ProgressView().controlSize(.mini).tint(PocketTheme.brandText)
                Text(L10n.t("运行中"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(PocketTheme.brandText)
            case .completed:
                Image(systemName: "checkmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(.green)
                Text(L10n.t("已完成"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.green)
            case .failed:
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.red)
                Text(L10n.t("执行失败"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.red)
            }
        }
    }

    private var promptSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.t("委派指令"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(run.prompt)
                .font(.footnote)
                .foregroundStyle(.primary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    Color(uiColor: .secondarySystemGroupedBackground),
                    in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                )
        }
    }

    private var executionSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L10n.t("执行过程与结果"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                if isLoadingChild {
                    ProgressView().controlSize(.mini)
                }
            }

            if !childMessages.isEmpty || !childSteps.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    if !childSteps.isEmpty {
                        let toolCalls = childSteps.compactMap { event -> (id: String, name: String, detail: String)? in
                            if case .toolCall(_, _, let callId, let name, let detail, _) = event {
                                return (callId, name, detail)
                            }
                            return nil
                        }
                        if !toolCalls.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                ForEach(toolCalls.suffix(8), id: \.id) { call in
                                    HStack(spacing: 6) {
                                        Image(systemName: "terminal")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                        Text(call.detail.isEmpty || call.detail == call.name ? call.name : "\(call.name): \(call.detail)")
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                }
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                Color(uiColor: .tertiarySystemFill).opacity(0.6),
                                in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                            )
                        }
                    }

                    ForEach(childMessages.suffix(12)) { msg in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(msg.isUser ? L10n.t("引导") : "@\(run.slug)")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(msg.isUser ? PocketTheme.brandText : .secondary)
                            Text(msg.text)
                                .font(.footnote)
                                .foregroundStyle(.primary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            Color(uiColor: .secondarySystemGroupedBackground),
                            in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                        )
                    }
                }
            } else if !run.resultSummary.isEmpty {
                Text(run.resultSummary)
                    .font(.footnote)
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        Color(uiColor: .secondarySystemGroupedBackground),
                        in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                    )
            } else if isLoadingChild {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L10n.t("正在读取子会话进度…"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding(12)
            } else {
                Text(effectiveStatus == .running ? L10n.t("子智能体正在后台执行中，稍后可点右上角刷新查看进展。") : L10n.t("暂无详细输出记录。"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        Color(uiColor: .secondarySystemGroupedBackground),
                        in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                    )
            }
        }
    }

    private var steerBar: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(alignment: .bottom, spacing: 8) {
                TextField(L10n.t("插话引导…"), text: $steerDraft, axis: .vertical)
                    .lineLimit(1...4)
                    .font(.subheadline)
                    .focused($steerFocused)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(
                        Color(uiColor: .secondarySystemGroupedBackground),
                        in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                    )
                    .accessibilityIdentifier("subagent-steer-input")

                Button {
                    Task { await sendSteer() }
                } label: {
                    Group {
                        if isSendingSteer {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.title2)
                                .foregroundStyle(canSubmitSteer ? PocketTheme.brand : Color.secondary.opacity(0.4))
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .disabled(!canSubmitSteer)
                .accessibilityLabel(L10n.t("发送引导"))
                .accessibilityIdentifier("subagent-steer-send")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(.bar)
        }
    }

    private var canSubmitSteer: Bool {
        !isSendingSteer && !steerDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func banner(text: String, isError: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .foregroundStyle(isError ? .red : .green)
            Text(text)
                .font(.footnote)
                .foregroundStyle(isError ? .red : .primary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(
            (isError ? Color.red : Color.green).opacity(0.1),
            in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
        )
    }

    private func loadChildHistory() async {
        guard let childId = run.childSessionId, !childId.isEmpty,
              let client = model.syncClient else { return }
        isLoadingChild = true
        defer { isLoadingChild = false }
        do {
            let page = try await client.page(sessionId: childId, maxMessages: 30)
            var msgs: [DSHMessage] = []
            var steps: [DSHStepEvent] = []
            for record in page.records {
                switch record {
                case .message(let m) where !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty:
                    msgs.append(m)
                case .step(let s):
                    steps.append(s)
                default:
                    break
                }
            }
            childMessages = msgs
            childSteps = steps
            errorMessage = nil
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }

    private func stopSubagent(childSessionId: String) async {
        guard let client = model.syncClient else { return }
        isStopping = true
        errorMessage = nil
        defer { isStopping = false }
        do {
            try await client.subagentInterrupt(childSessionId: childSessionId)
            statusOverride = .completed
            feedbackMessage = L10n.t("已发送停止指令。")
            Task { await model.loadSessions(silently: true) }
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }

    private func sendSteer() async {
        guard let childId = run.childSessionId, !childId.isEmpty,
              let client = model.syncClient else { return }
        let text = steerDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        isSendingSteer = true
        errorMessage = nil
        defer { isSendingSteer = false }
        do {
            let mode: PromptMode = effectiveStatus == .running ? .steer : .queue
            try await client.subagentSteer(childSessionId: childId, text: text, mode: mode)
            steerDraft = ""
            steerFocused = false
            statusOverride = .running
            feedbackMessage = L10n.t("已发送插话引导。")
            await loadChildHistory()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }
}
