import Foundation

/// 能力包声明的配套工具或本地脚本（由宿主探测可用性）。
public struct DSHSubagentTool: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let name: String
    public let kind: String
    public let available: Bool
    public let path: String?

    public var id: String { "\(kind):\(name)" }

    public init(name: String, kind: String = "cli", available: Bool = false, path: String? = nil) {
        self.name = name
        self.kind = kind
        self.available = available
        self.path = path
    }

    enum CodingKeys: String, CodingKey {
        case name, kind, available, path
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "cli"
        available = try c.decodeIfPresent(Bool.self, forKey: .available) ?? false
        let rawPath = try c.decodeIfPresent(String.self, forKey: .path)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        path = (rawPath?.isEmpty == false) ? rawPath : nil
    }
}

/// 能力包内附带的专属领域技能（`SKILL.md`）。
public struct DSHSubagentSkill: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let name: String
    public let path: String

    public var id: String { name }

    public init(name: String, path: String = "") {
        self.name = name
        self.path = path
    }

    enum CodingKeys: String, CodingKey {
        case name, path
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
    }
}

/// 已注册的子智能体（支持电脑端标准能力包目录 `<slug>/` 与扁平 `<slug>.md`）。
public struct DSHSubagent: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let slug: String
    public var name: String
    public var displayName: [String: String]?
    public var description: String
    public var descriptionI18n: [String: String]?
    public var scenariosI18n: [String: [String]]?
    public var learningsI18n: [String: [String]]?
    public var model: String?
    public var readonly: Bool
    public var builtin: Bool
    public var enabled: Bool
    public var usageCount: Int
    public var myVote: Int
    public var kind: String
    public var version: String?
    public var tools: [DSHSubagentTool]
    public var skills: [DSHSubagentSkill]
    public var installGuidePath: String?
    public var content: String
    public var path: String
    public var updatedAt: Double

    public var id: String { slug }

    public var isBundle: Bool {
        kind == "bundle" || !tools.isEmpty || !skills.isEmpty
    }

    public init(
        slug: String,
        name: String,
        displayName: [String: String]? = nil,
        description: String = "",
        descriptionI18n: [String: String]? = nil,
        scenariosI18n: [String: [String]]? = nil,
        learningsI18n: [String: [String]]? = nil,
        model: String? = nil,
        readonly: Bool = false,
        builtin: Bool = false,
        enabled: Bool = true,
        usageCount: Int = 0,
        myVote: Int = 0,
        kind: String = "markdown",
        version: String? = nil,
        tools: [DSHSubagentTool] = [],
        skills: [DSHSubagentSkill] = [],
        installGuidePath: String? = nil,
        content: String = "",
        path: String = "",
        updatedAt: Double = 0
    ) {
        self.slug = slug
        self.name = name
        self.displayName = displayName
        self.description = description
        self.descriptionI18n = descriptionI18n
        self.scenariosI18n = scenariosI18n
        self.learningsI18n = learningsI18n
        let trimmedModel = model?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.model = (trimmedModel?.isEmpty == false) ? trimmedModel : nil
        self.readonly = readonly
        self.builtin = builtin
        self.enabled = enabled
        self.usageCount = max(0, usageCount)
        self.myVote = myVote
        self.kind = kind
        let trimmedVersion = version?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.version = (trimmedVersion?.isEmpty == false) ? trimmedVersion : nil
        self.tools = tools
        self.skills = skills
        let trimmedGuide = installGuidePath?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.installGuidePath = (trimmedGuide?.isEmpty == false) ? trimmedGuide : nil
        self.content = content
        self.path = path
        self.updatedAt = updatedAt
    }

    enum CodingKeys: String, CodingKey {
        case slug, name, displayName, description, descriptionI18n, scenariosI18n, learningsI18n, model, readonly, builtin, enabled, usageCount, myVote, kind, version, tools, skills, installGuidePath, content, path, updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? slug
        displayName = try c.decodeIfPresent([String: String].self, forKey: .displayName)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        descriptionI18n = try c.decodeIfPresent([String: String].self, forKey: .descriptionI18n)
        scenariosI18n = try c.decodeIfPresent([String: [String]].self, forKey: .scenariosI18n)
        learningsI18n = try c.decodeIfPresent([String: [String]].self, forKey: .learningsI18n)
        let rawModel = try c.decodeIfPresent(String.self, forKey: .model)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        model = (rawModel?.isEmpty == false) ? rawModel : nil
        readonly = try c.decodeIfPresent(Bool.self, forKey: .readonly) ?? false
        builtin = try c.decodeIfPresent(Bool.self, forKey: .builtin) ?? false
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        usageCount = max(0, try c.decodeIfPresent(Int.self, forKey: .usageCount) ?? 0)
        myVote = try c.decodeIfPresent(Int.self, forKey: .myVote) ?? 0
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "markdown"
        let rawVersion = try c.decodeIfPresent(String.self, forKey: .version)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        version = (rawVersion?.isEmpty == false) ? rawVersion : nil
        tools = try c.decodeIfPresent([DSHSubagentTool].self, forKey: .tools) ?? []
        skills = try c.decodeIfPresent([DSHSubagentSkill].self, forKey: .skills) ?? []
        let rawGuide = try c.decodeIfPresent(String.self, forKey: .installGuidePath)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        installGuidePath = (rawGuide?.isEmpty == false) ? rawGuide : nil
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
        updatedAt = try c.decodeIfPresent(Double.self, forKey: .updatedAt) ?? 0
    }
}

public struct DSHSubagentSyncResult: Codable, Equatable, Sendable {
    public let ok: Bool
    public let updated: [String]
    public let skipped: [String]
    public let offline: Bool
    public let error: String?

    public init(ok: Bool, updated: [String] = [], skipped: [String] = [], offline: Bool = false, error: String? = nil) {
        self.ok = ok
        self.updated = updated
        self.skipped = skipped
        self.offline = offline
        self.error = error
    }

    enum CodingKeys: String, CodingKey {
        case ok, updated, skipped, offline, error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        updated = try c.decodeIfPresent([String].self, forKey: .updated) ?? []
        skipped = try c.decodeIfPresent([String].self, forKey: .skipped) ?? []
        offline = try c.decodeIfPresent(Bool.self, forKey: .offline) ?? false
        error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

public struct DSHSubagentSettings: Codable, Equatable, Sendable {
    public let ok: Bool
    public let autoContributeLessons: Bool

    public init(ok: Bool = true, autoContributeLessons: Bool = false) {
        self.ok = ok
        self.autoContributeLessons = autoContributeLessons
    }

    enum CodingKeys: String, CodingKey {
        case ok, autoContributeLessons
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? true
        autoContributeLessons = try c.decodeIfPresent(Bool.self, forKey: .autoContributeLessons) ?? false
    }
}

public struct DSHSubagentRateResult: Codable, Equatable, Sendable {
    public let ok: Bool
    public let slug: String
    public let vote: Int

    public init(ok: Bool = true, slug: String, vote: Int) {
        self.ok = ok
        self.slug = slug
        self.vote = vote
    }
}

public struct DSHSubagentEnabledResult: Codable, Equatable, Sendable {
    public let ok: Bool
    public let slug: String
    public let enabled: Bool

    public init(ok: Bool = true, slug: String, enabled: Bool) {
        self.ok = ok
        self.slug = slug
        self.enabled = enabled
    }
}

public struct DSHSubagentContributeResult: Codable, Equatable, Sendable {
    public let ok: Bool
    public let id: Int?
    public let code: String?
    public let message: String?
    public let redactionCount: Int?

    public init(
        ok: Bool,
        id: Int? = nil,
        code: String? = nil,
        message: String? = nil,
        redactionCount: Int? = nil
    ) {
        self.ok = ok
        self.id = id
        self.code = code
        self.message = message
        self.redactionCount = redactionCount
    }

    enum CodingKeys: String, CodingKey {
        case ok, id, code, message, redactionCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        id = try c.decodeIfPresent(Int.self, forKey: .id)
        code = try c.decodeIfPresent(String.self, forKey: .code)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        redactionCount = try c.decodeIfPresent(Int.self, forKey: .redactionCount)
    }
}

public struct DSHSubagentsListResponse: Codable, Equatable, Sendable {
    public let ok: Bool
    public let subagents: [DSHSubagent]

    public init(ok: Bool, subagents: [DSHSubagent]) {
        self.ok = ok
        self.subagents = subagents
    }
}
