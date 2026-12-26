import SwiftUI
import DSHKit

/// 对话时间线与过程列表中的子智能体活动卡片：
/// 展示 `@<slug>` 等宽胶囊、任务摘要、实时状态指示器（运行中转圈 / 绿色完成 / 红色失败）与点击进入详情的箭头。
struct SubagentActivityCard: View {
    let run: DSHSubagentRun
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(alignment: .center, spacing: 10) {
                statusBadge
                    .frame(width: 22, height: 22)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text("@\(run.slug)")
                            .font(.caption2.monospaced().weight(.semibold))
                            .foregroundStyle(PocketTheme.brandText)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(PocketTheme.brand.opacity(0.12), in: Capsule())
                            .lineLimit(1)
                            .truncationMode(.tail)

                        Text(statusLabel)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(statusColor)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }

                    if !displayTitle.isEmpty {
                        Text(displayTitle)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }

                    if run.status != .running && !run.resultSummary.isEmpty {
                        Text(run.resultSummary)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }

                Spacer(minLength: 4)

                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(
                Color(uiColor: .secondarySystemBackground),
                in: RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: PocketTheme.Radius.control, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 0.75)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("subagent-activity-card-\(run.slug)")
    }

    private var displayTitle: String {
        if !run.label.isEmpty { return run.label }
        if !run.prompt.isEmpty { return run.prompt }
        return L10n.t("子智能体任务")
    }

    private var statusLabel: String {
        switch run.status {
        case .running: L10n.t("运行中")
        case .completed: L10n.t("已完成")
        case .failed: L10n.t("执行失败")
        }
    }

    private var statusColor: Color {
        switch run.status {
        case .running: PocketTheme.brandText
        case .completed: .green
        case .failed: .red
        }
    }

    private var borderColor: Color {
        switch run.status {
        case .running: PocketTheme.brand.opacity(0.35)
        case .completed: Color(uiColor: .separator).opacity(0.35)
        case .failed: Color.red.opacity(0.35)
        }
    }

    @ViewBuilder
    private var statusBadge: some View {
        switch run.status {
        case .running:
            ProgressView()
                .controlSize(.small)
                .tint(PocketTheme.brandText)
        case .completed:
            Image(systemName: "checkmark.circle.fill")
                .font(.subheadline)
                .foregroundStyle(.green)
        case .failed:
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.subheadline)
                .foregroundStyle(.red)
        }
    }
}
