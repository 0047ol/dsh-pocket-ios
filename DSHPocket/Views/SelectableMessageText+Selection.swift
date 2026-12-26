import UIKit

/// 仅允许「拷贝」标准动作的 UITextView 子类：屏蔽查询、翻译、搜索网页、共享、全选、朗读与 Writing Tools。
final class CopyQuoteOnlyTextView: UITextView {
    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        if #available(iOS 18.0, *) {
            writingToolsBehavior = .none
        }
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        if #available(iOS 18.0, *) {
            writingToolsBehavior = .none
        }
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        action == #selector(UIResponderStandardEditActions.copy(_:)) && selectedRange.length > 0
    }
}

extension SelectableMessageText.Coordinator {
    func textViewDidChangeSelection(_ textView: UITextView) {
        let range = textView.selectedRange
        let text = Self.safeSubstring(in: textView.text ?? "", range: range)
        onSelectionChange?(text)
    }

    /// iOS 16+：选中文本后的编辑菜单仅保留「拷贝」与「引用」，隐藏所有其他系统菜单项。
    func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                  suggestedActions: [UIMenuElement]) -> UIMenu? {
        let selected = Self.safeSubstring(in: textView.text ?? "", range: range)
        guard !selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return UIMenu(children: [])
        }
        let copyAction = UIAction(
            title: L10n.t("拷贝"),
            image: UIImage(systemName: "doc.on.doc")
        ) { _ in
            UIPasteboard.general.string = selected
        }
        let quoteAction = UIAction(
            title: L10n.t("引用"),
            image: UIImage(systemName: "quote.opening")
        ) { [weak self] _ in
            self?.onQuoteSelection?(selected)
        }
        return UIMenu(children: [copyAction, quoteAction])
    }

    private static func safeSubstring(in text: String, range: NSRange) -> String {
        let ns = text as NSString
        guard range.location != NSNotFound,
              range.length > 0,
              range.location >= 0,
              range.location + range.length <= ns.length else {
            return ""
        }
        return ns.substring(with: range)
    }
}
