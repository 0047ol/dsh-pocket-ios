import SwiftUI
import DSHKit

/// 手动新建子智能体弹窗：直接生成 `~/.dsh/dsh-pocket-ios/subagents/<slug>.md`。
struct SubagentCreateSheet: View {
    @Bindable var model: ConnectionModel
    var onCreated: () -> Void

    @State private var name = ""
    @State private var slug = ""
    @State private var hasEditedSlug = false
    @State private var descriptionText = ""
    @State private var modelName = ""
    @State private var readonly = false
    @State private var content = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?
    @FocusState private var focusedField: Field?
    @Environment(\.dismiss) private var dismiss

    private enum Field: Hashable { case name, slug, description, model, content }

    private var normalizedSlug: String {
        slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var slugIsValid: Bool {
        DSHSubagentMentionParser.isValidSlug(normalizedSlug)
    }

    private var canSubmit: Bool {
        !isSubmitting && slugIsValid && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(L10n.t("名称（如：Research for GitHub）"), text: $name)
                        .focused($focusedField, equals: .name)
                        .onChange(of: name) { _, newValue in
                            if !hasEditedSlug {
                                slug = DSHSubagentMentionParser.suggestedSlug(from: newValue)
                            }
                        }

                    TextField(L10n.t("标识 slug（如：research-for-github）"), text: $slug)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())
                        .focused($focusedField, equals: .slug)
                        .onChange(of: slug) { _, _ in
                            if focusedField == .slug { hasEditedSlug = true }
                        }

                    TextField(L10n.t("一句话简介（可选）"), text: $descriptionText, axis: .vertical)
                        .lineLimit(1...3)
                        .focused($focusedField, equals: .description)

                    Toggle(L10n.t("只读模式（不改生产代码）"), isOn: $readonly)

                    TextField(L10n.t("指定模型（留空跟随默认）"), text: $modelName)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())
                        .focused($focusedField, equals: .model)
                } header: {
                    Text(L10n.t("基本信息"))
                } footer: {
                    if !normalizedSlug.isEmpty && !slugIsValid {
                        Text(L10n.t("标识需以小写字母开头，仅含小写字母、数字和连字符，最多 32 位，不能为 lead。"))
                            .foregroundStyle(.red)
                    } else if slugIsValid {
                        Text(L10n.tf("保存后可在任意对话中输入 @%@ 唤出。", normalizedSlug))
                    } else if !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && normalizedSlug.isEmpty {
                        Text(L10n.t("中文名称请手动填写英文或数字标识（如 research-for-github）。"))
                            .foregroundStyle(PocketTheme.brandText)
                    } else {
                        Text(L10n.t("标识需以小写字母开头，仅含小写字母、数字和连字符，最多 32 位，不能为 lead。"))
                    }
                }

                Section(L10n.t("Markdown 指令")) {
                    TextEditor(text: $content)
                        .font(.callout.monospaced())
                        .frame(minHeight: 160)
                        .focused($focusedField, equals: .content)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    Button {
                        focusedField = nil
                        Task { await create() }
                    } label: {
                        HStack {
                            Spacer()
                            if isSubmitting { ProgressView().controlSize(.small) }
                            Text(L10n.t("创建子智能体"))
                                .fontWeight(.semibold)
                            Spacer()
                        }
                    }
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("subagent-create-submit")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(L10n.t("新建子智能体"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(L10n.t("取消")) { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        focusedField = nil
                        Task { await create() }
                    } label: {
                        if isSubmitting {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(L10n.t("创建"))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(!canSubmit)
                    .accessibilityIdentifier("subagent-create-toolbar-submit")
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(L10n.t("完成")) { focusedField = nil }
                }
            }
        }
    }

    private func create() async {
        guard let client = model.syncClient else { return }
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanDesc = descriptionText.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanModel = modelName.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            _ = try await client.subagentsSave(
                slug: normalizedSlug,
                name: cleanName,
                description: cleanDesc,
                model: cleanModel.isEmpty ? nil : cleanModel,
                readonly: readonly,
                content: content
            )
            onCreated()
        } catch {
            errorMessage = SubagentPresentation.errorMessage(for: error)
        }
    }
}
