import Foundation

/// 纯逻辑的 `@slug` 提及解析与子智能体候选过滤工具（用于输入框实时补全）。
public enum DSHSubagentMentionParser {
    /// 检测 `text` 末尾是否存在正在输入的 `@query`（前面必须是字符串起点或空白符，且 query 不含空白）。
    public static func activeQuery(in text: String) -> (range: Range<String.Index>, query: String)? {
        guard !text.isEmpty else { return nil }

        var idx = text.endIndex
        while idx > text.startIndex {
            let prev = text.index(before: idx)
            let ch = text[prev]
            if ch.isWhitespace {
                return nil
            }
            if ch == "@" {
                if prev > text.startIndex {
                    let beforeAt = text[text.index(before: prev)]
                    guard beforeAt.isWhitespace else { return nil }
                }
                let queryStart = text.index(after: prev)
                let query = String(text[queryStart..<text.endIndex])
                return (range: prev..<text.endIndex, query: query)
            }
            idx = prev
        }
        return nil
    }

    /// 将 `text` 末尾正在输入的 `@query` 替换为 `@<slug> `。
    public static func applying(slug: String, to text: String) -> String {
        guard let match = activeQuery(in: text) else { return text }
        var result = text
        result.replaceSubrange(match.range, with: "@\(slug) ")
        return result
    }

    /// 按 query 过滤子智能体：slug 前缀匹配优先，其次 slug / name / description 子串匹配。
    public static func filter(_ subagents: [DSHSubagent], query: String) -> [DSHSubagent] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return subagents }

        let prefixMatches = subagents.filter { $0.slug.lowercased().hasPrefix(q) }
        let prefixSlugs = Set(prefixMatches.map(\.slug))
        let otherMatches = subagents.filter { item in
            guard !prefixSlugs.contains(item.slug) else { return false }
            return item.slug.lowercased().contains(q)
                || item.name.lowercased().contains(q)
                || item.description.lowercased().contains(q)
        }
        return prefixMatches + otherMatches
    }

    /// 校验子智能体 slug 规则：小写 `[a-z][a-z0-9-]*`，最长 32 位，不能为 `lead`。
    public static func isValidSlug(_ slug: String) -> Bool {
        guard !slug.isEmpty, slug.count <= 32, slug != "lead" else { return false }
        let bytes = Array(slug.utf8)
        guard let first = bytes.first, first >= UInt8(ascii: "a"), first <= UInt8(ascii: "z") else {
            return false
        }
        for b in bytes {
            let isLower = b >= UInt8(ascii: "a") && b <= UInt8(ascii: "z")
            let isDigit = b >= UInt8(ascii: "0") && b <= UInt8(ascii: "9")
            let isDash = b == UInt8(ascii: "-")
            if !(isLower || isDigit || isDash) { return false }
        }
        return true
    }

    /// 从任意显示名推导一个初步的 ASCII slug 建议（仅保留合法字符，空则返回空串）。
    public static func suggestedSlug(from name: String) -> String {
        let lower = name.lowercased()
        var out = ""
        var prevDash = false
        for scalar in lower.unicodeScalars {
            let v = scalar.value
            let isLower = v >= 97 && v <= 122
            let isDigit = v >= 48 && v <= 57
            if isLower || isDigit {
                out.append(Character(scalar))
                prevDash = false
            } else if !out.isEmpty && !prevDash {
                out.append("-")
                prevDash = true
            }
        }
        while out.hasSuffix("-") { out.removeLast() }
        if out.count > 32 {
            out = String(out.prefix(32))
            while out.hasSuffix("-") { out.removeLast() }
        }
        if out == "lead" { return "agent-lead" }
        if let first = out.utf8.first, !(first >= UInt8(ascii: "a") && first <= UInt8(ascii: "z")) {
            let prefixed = "agent-\(out)"
            return String(prefixed.prefix(32))
        }
        return out
    }
}
