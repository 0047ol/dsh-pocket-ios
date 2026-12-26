import SwiftUI
import DSHKit

/// 自定义子智能体详情页中的「贡献到平台」区块（仅对 `builtin == false` 显示）。
struct SubagentContributeSection: View {
    @Bindable var model: ConnectionModel
    let slug: String
    let isDisabled: Bool

    @State private var showingConfirm = false
    @State private var isContributing = false
    @State private var statusFeedback: (icon: String, color: Color, text: String)?

    var body: some View {
        Section {
            Button {
                showingConfirm = true
            } label: {
                HStack(spacing: 8) {
                    if isContributing {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "arrow.up.circle")
                            .foregroundStyle(PocketTheme.brandText)
                    }
                    Text(isContributing ? L10n.t("正在脱敏并上传…") : L10n.t("贡献到平台"))
                        .foregroundStyle(PocketTheme.brandText)
                }
            }
            .disabled(isDisabled || isContributing || !model.connection.isConnected || model.demo.isDemoMode)
            .accessibilityIdentifier("subagent-detail-contribute-button")

            if let feedback = statusFeedback {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: feedback.icon)
                        .font(.caption)
                        .foregroundStyle(feedback.color)
                        .padding(.top, 1.5)
                    Text(feedback.text)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier("subagent-detail-contribute-status")
            }
        } footer: {
            Text(L10n.t("将自动脱敏（抹除密钥、路径与邮箱）并打包上传给官方评估，不会公开展示。"))
        }
        .alert(L10n.t("贡献到平台？"), isPresented: $showingConfirm) {
            Button(L10n.t("确认贡献")) {
                Task { await submitContribution() }
            }
            Button(L10n.t("取消"), role: .cancel) {}
        } message: {
            Text(L10n.t("将自动脱敏（抹除密钥、路径与邮箱）并打包上传给官方评估，不会公开展示。"))
        }
    }

    private func submitContribution() async {
        guard !isContributing, let client = model.syncClient else { return }
        isContributing = true
        defer { isContributing = false }
        do {
            let res = try await client.subagentsContribute(slug: slug)
            if res.ok {
                statusFeedback = ("checkmark.circle.fill", .green, L10n.t("已贡献到平台，感谢分享"))
            } else if res.code == "DUPLICATE_SUBMISSION" {
                statusFeedback = ("info.circle.fill", .secondary, L10n.t("当前版本已贡献过，修改内容后再提交"))
            } else if res.code == "RATE_LIMITED" {
                statusFeedback = ("exclamationmark.triangle.fill", .orange, L10n.t("今日贡献次数已达上限，请明天再试"))
            } else {
                statusFeedback = (
                    "exclamationmark.circle.fill",
                    .red,
                    res.message ?? L10n.t("请求失败，请稍后重试。")
                )
            }
        } catch {
            statusFeedback = (
                "exclamationmark.circle.fill",
                .red,
                SubagentPresentation.errorMessage(for: error)
            )
        }
    }
}
