import Foundation

/// 一次子智能体委派调用的运行状态。
public enum DSHSubagentRunStatus: String, Equatable, Hashable, Sendable {
    case running
    case completed
    case failed
}

/// 轻量级子会话索引条目（纯值类型，供 `DSHSubagentRunExtractor` 在 DSHKit 内单测匹配）。
public struct DSHSubagentSessionInfo: Identifiable, Equatable, Hashable, Sendable {
    public let sessionId: String
    public let parentSessionId: String?
    public let title: String
    public let running: Bool
    public let updatedAt: Double

    public var id: String { sessionId }

    public init(
        sessionId: String,
        parentSessionId: String? = nil,
        title: String = "",
        running: Bool = false,
        updatedAt: Double = 0
    ) {
        self.sessionId = sessionId
        self.parentSessionId = parentSessionId
        self.title = title
        self.running = running
        self.updatedAt = updatedAt
    }
}

/// 对话时间线中单次 `subagent` / `subagent_fork` 调用的结构化视图模型。
public struct DSHSubagentRun: Identifiable, Equatable, Hashable, Sendable {
    public let callId: String
    public let slug: String
    public let label: String
    public let prompt: String
    public let status: DSHSubagentRunStatus
    public let resultSummary: String
    public let childSessionId: String?

    public var id: String { callId }

    public init(
        callId: String,
        slug: String,
        label: String,
        prompt: String,
        status: DSHSubagentRunStatus,
        resultSummary: String = "",
        childSessionId: String? = nil
    ) {
        self.callId = callId
        self.slug = slug
        self.label = label
        self.prompt = prompt
        self.status = status
        self.resultSummary = resultSummary
        self.childSessionId = childSessionId
    }
}

/// 纯逻辑提取器：
/// 1) 从 `subagent` / `subagent_fork` 工具调用入参 + 结果 + 同父会话子会话列表中解析 `DSHSubagentRun`；
/// 2) 跨全部父会话索引与某个已注册 `DSHSubagent` 匹配的子会话（支持实时运行数 + 最近执行记录）。
public enum DSHSubagentRunExtractor {
    public static func isSubagentTool(_ name: String) -> Bool {
        name == "subagent" || name == "subagent_fork"
    }

    public static func extract(
        callId: String,
        toolName: String,
        arguments: String,
        detail: String = "",
        finished: Bool,
        isError: Bool,
        resultText: String = "",
        parentSessionId: String? = nil,
        childSessions: [DSHSubagentSessionInfo] = []
    ) -> DSHSubagentRun {
        let parsed = parseArguments(arguments)
        let rawName = firstNonEmpty(parsed.name, parsed.slug)
        let slug = normalizedSlug(from: rawName, fallbackPrompt: parsed.prompt, fallbackDetail: detail)
        let label = firstNonEmpty(
            parsed.label,
            detail != toolName ? detail : "",
            firstLine(of: parsed.prompt),
            rawName
        )
        let prompt = parsed.prompt

        let scopedChildren: [DSHSubagentSessionInfo]
        if let parentSessionId, !parentSessionId.isEmpty {
            scopedChildren = childSessions.filter { $0.parentSessionId == parentSessionId }
        } else {
            scopedChildren = childSessions
        }

        let explicitChildId = extractSessionId(from: resultText)
        let matchedChild = explicitChildId.flatMap { id in
            scopedChildren.first(where: { $0.sessionId == id })
        } ?? matchChildSession(slug: slug, label: label, runningPreferred: !finished, in: scopedChildren)

        let childSessionId = explicitChildId ?? matchedChild?.sessionId
        let status: DSHSubagentRunStatus
        if isError {
            status = .failed
        } else if finished {
            status = .completed
        } else if let matchedChild, !matchedChild.running, !resultText.isEmpty {
            status = .completed
        } else {
            status = .running
        }

        return DSHSubagentRun(
            callId: callId,
            slug: slug,
            label: label,
            prompt: prompt,
            status: status,
            resultSummary: summarizeResult(resultText),
            childSessionId: childSessionId
        )
    }

    /// 按已注册的 `DSHSubagent` 匹配所有父会话下的子会话，拆出正在运行（`active`）与最近记录（`recent`）。
    public static func matchingSessions(
        for subagent: DSHSubagent,
        in allSubagentSessions: [DSHSubagentSessionInfo],
        recentLimit: Int = 5
    ) -> (active: [DSHSubagentSessionInfo], recent: [DSHSubagentSessionInfo]) {
        let matched = allSubagentSessions
            .filter { sessionMatches(subagent: subagent, session: $0) }
            .sorted { lhs, rhs in
                if lhs.running != rhs.running { return lhs.running && !rhs.running }
                if lhs.updatedAt != rhs.updatedAt { return lhs.updatedAt > rhs.updatedAt }
                return lhs.sessionId < rhs.sessionId
            }
        let active = matched.filter(\.running)
        let recent = Array(matched.prefix(max(0, recentLimit)))
        return (active: active, recent: recent)
    }

    /// 由子会话记录构造可直接交给 `SubagentRunSheet` 展示的 `DSHSubagentRun`。
    public static func run(from session: DSHSubagentSessionInfo, slug: String) -> DSHSubagentRun {
        DSHSubagentRun(
            callId: "session-\(session.sessionId)",
            slug: slug,
            label: session.title.trimmingCharacters(in: .whitespacesAndNewlines),
            prompt: "",
            status: session.running ? .running : .completed,
            resultSummary: "",
            childSessionId: session.sessionId
        )
    }

    // MARK: - Private helpers

    private struct ParsedArgs {
        var name: String = ""
        var slug: String = ""
        var label: String = ""
        var prompt: String = ""
    }

    private static func parseArguments(_ raw: String) -> ParsedArgs {
        guard !raw.isEmpty,
              let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return ParsedArgs()
        }
        return ParsedArgs(
            name: firstString(in: obj, keys: ["name", "agent", "subagent"]),
            slug: firstString(in: obj, keys: ["slug"]),
            label: firstString(in: obj, keys: ["label", "title", "description", "summary"]),
            prompt: firstString(in: obj, keys: ["prompt", "task", "instruction", "input", "message"])
        )
    }

    private static func firstString(in obj: [String: Any], keys: [String]) -> String {
        for key in keys {
            if let s = obj[key] as? String {
                let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return trimmed }
            }
        }
        return ""
    }

    private static func firstNonEmpty(_ values: String...) -> String {
        for value in values {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return ""
    }

    private static func firstLine(of text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let line = trimmed.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true)
            .first.map(String.init) ?? trimmed
        return String(line.prefix(120))
    }

    private static func normalizedSlug(from rawName: String, fallbackPrompt: String, fallbackDetail: String) -> String {
        let clean = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "@"))
            .lowercased()
        if DSHSubagentMentionParser.isValidSlug(clean) {
            return clean
        }
        if let mention = firstMentionSlug(in: fallbackPrompt) ?? firstMentionSlug(in: fallbackDetail) {
            return mention
        }
        let suggested = DSHSubagentMentionParser.suggestedSlug(from: clean)
        if DSHSubagentMentionParser.isValidSlug(suggested) {
            return suggested
        }
        return "subagent"
    }

    private static func firstMentionSlug(in text: String) -> String? {
        guard !text.isEmpty else { return nil }
        let pattern = #"(?:^|\s)@([a-z][a-z0-9-]{0,31})\b"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: []) else { return nil }
        let nsRange = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let match = regex.firstMatch(in: text, range: nsRange),
              match.numberOfRanges >= 2,
              let range = Range(match.range(at: 1), in: text) else { return nil }
        let candidate = String(text[range])
        return DSHSubagentMentionParser.isValidSlug(candidate) ? candidate : nil
    }

    private static func extractSessionId(from resultText: String) -> String? {
        let trimmed = resultText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let data = trimmed.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            for key in ["childSessionId", "sessionId", "session_id"] {
                if let id = obj[key] as? String, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return id.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
        }
        return nil
    }

    private static func matchChildSession(
        slug: String,
        label: String,
        runningPreferred: Bool,
        in sessions: [DSHSubagentSessionInfo]
    ) -> DSHSubagentSessionInfo? {
        guard !sessions.isEmpty else { return nil }
        let sorted = sessions.sorted { lhs, rhs in
            if runningPreferred && lhs.running != rhs.running { return lhs.running && !rhs.running }
            return lhs.updatedAt > rhs.updatedAt
        }
        let loweredLabel = label.lowercased()
        if !loweredLabel.isEmpty,
           let exactLabel = sorted.first(where: { $0.title.lowercased().contains(loweredLabel) }) {
            return exactLabel
        }
        if slug != "subagent",
           let bySlug = sorted.first(where: { titleContainsSlug($0.title, slug: slug) }) {
            return bySlug
        }
        return runningPreferred ? sorted.first(where: \.running) : nil
    }

    private static func sessionMatches(subagent: DSHSubagent, session: DSHSubagentSessionInfo) -> Bool {
        let title = session.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return false }
        if titleContainsSlug(title, slug: subagent.slug) {
            return true
        }
        let name = subagent.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if name.count >= 2 && title.lowercased().contains(name) {
            return true
        }
        return false
    }

    private static func titleContainsSlug(_ title: String, slug: String) -> Bool {
        let loweredTitle = title.lowercased()
        let loweredSlug = slug.lowercased()
        if loweredTitle.contains("@\(loweredSlug)") { return true }
        let escaped = NSRegularExpression.escapedPattern(for: loweredSlug)
        let pattern = "(?:^|[^a-z0-9-])\(escaped)(?:$|[^a-z0-9-])"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: []) else { return false }
        let range = NSRange(loweredTitle.startIndex..<loweredTitle.endIndex, in: loweredTitle)
        return regex.firstMatch(in: loweredTitle, range: range) != nil
    }

    private static func summarizeResult(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        if let data = trimmed.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            for key in ["summary", "result", "output", "text", "message"] {
                if let s = obj[key] as? String {
                    let clean = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !clean.isEmpty { return String(clean.prefix(400)) }
                }
            }
        }
        return String(trimmed.prefix(400))
    }
}
