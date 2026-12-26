import Foundation

extension DSHClient {
    private func subagentsPost<Response: Decodable>(
        op: String,
        body: [String: Any],
        timeout: TimeInterval = 20
    ) async throws -> Response {
        var request = URLRequest(url: baseURL.appendingPathComponent("dsh-pocket-ios/subagents.\(op)"))
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let deviceToken, !deviceToken.isEmpty {
            request.setValue(deviceToken, forHTTPHeaderField: "x-dsh-pocket-device")
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        let (data, httpResp) = try await self.http.data(for: request)
        if let error = DSHError.from(status: httpResp.statusCode,
                                     message: String(data: data, encoding: .utf8)) {
            throw error
        }
        return try JSONDecoder().decode(Response.self, from: data)
    }

    public func subagentsList() async throws -> [DSHSubagent] {
        let resp: DSHSubagentsListResponse = try await subagentsPost(op: "list", body: [:])
        return resp.subagents
    }

    public func subagentsSave(
        slug: String,
        name: String,
        description: String,
        model: String? = nil,
        readonly: Bool = false,
        content: String
    ) async throws -> DSHSubagent {
        struct SaveResponse: Decodable {
            let ok: Bool
            let subagent: DSHSubagent
        }
        let trimmedModel = model?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let body: [String: Any] = [
            "slug": slug,
            "name": name,
            "description": description,
            "model": trimmedModel,
            "readonly": readonly,
            "content": content,
        ]
        let resp: SaveResponse = try await subagentsPost(op: "save", body: body)
        return resp.subagent
    }

    public func subagentsDelete(slug: String) async throws {
        struct OkResponse: Decodable {
            let ok: Bool
        }
        let _: OkResponse = try await subagentsPost(op: "delete", body: ["slug": slug])
    }

    /// 触发宿主从云端注册表同步最新官方内置子智能体能力包。
    public func subagentsSync(force: Bool = true) async throws -> DSHSubagentSyncResult {
        try await subagentsPost(op: "sync", body: ["force": force], timeout: 30)
    }

    /// 读取或更新宿主子智能体偏好（如 `autoContributeLessons` 一键脱敏回流开关）。
    public func subagentsSettings(autoContributeLessons: Bool? = nil) async throws -> DSHSubagentSettings {
        var body: [String: Any] = [:]
        if let autoContributeLessons {
            body["autoContributeLessons"] = autoContributeLessons
        }
        return try await subagentsPost(op: "settings", body: body, timeout: 10)
    }

    /// 提交或清除对单个子智能体的 👍/👎 评价（`vote`: `1` / `-1` / `0`）。
    public func subagentsRate(slug: String, vote: Int, reason: String = "") async throws -> DSHSubagentRateResult {
        var body: [String: Any] = [
            "slug": slug,
            "vote": vote,
        ]
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            body["reason"] = trimmed
        }
        return try await subagentsPost(op: "rate", body: body, timeout: 10)
    }

    /// 启用或停用单个子智能体（内置与自定义均支持；停用后不再被主智能体自动召回或出现在 `@` 补全中）。
    public func subagentsSetEnabled(slug: String, enabled: Bool) async throws -> DSHSubagentEnabledResult {
        try await subagentsPost(
            op: "setEnabled",
            body: ["slug": slug, "enabled": enabled],
            timeout: 10
        )
    }

    /// 将用户自定义子智能体脱敏打包并贡献给官方平台评估（处理 200 / 409 重复 / 429 限流）。
    public func subagentsContribute(slug: String) async throws -> DSHSubagentContributeResult {
        var request = URLRequest(url: baseURL.appendingPathComponent("dsh-pocket-ios/subagents.contribute"))
        request.httpMethod = "POST"
        request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let deviceToken, !deviceToken.isEmpty {
            request.setValue(deviceToken, forHTTPHeaderField: "x-dsh-pocket-device")
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: ["slug": slug])

        let (data, httpResp) = try await self.http.data(for: request)
        if httpResp.statusCode == 200 || httpResp.statusCode == 409 || httpResp.statusCode == 429 {
            return try JSONDecoder().decode(DSHSubagentContributeResult.self, from: data)
        }
        if let error = DSHError.from(status: httpResp.statusCode,
                                     message: String(data: data, encoding: .utf8)) {
            throw error
        }
        return try JSONDecoder().decode(DSHSubagentContributeResult.self, from: data)
    }

    /// 中断正在运行的子智能体会话（走 DSH 标准 `session/cancel` RPC）。
    public func subagentInterrupt(childSessionId: String) async throws {
        try await rpcVoid(
            method: "session/cancel",
            args: ["request": ["sessionId": childSessionId]]
        )
    }

    /// 向子智能体会话发送插话引导或后续指令（走 DSH 标准 `session/prompt` RPC）。
    public func subagentSteer(
        childSessionId: String,
        text: String,
        mode: PromptMode = .steer,
        requestId: String = UUID().uuidString,
        timeZone: String = TimeZone.current.identifier
    ) async throws {
        let request = PromptPayload.request(
            requestId: requestId,
            sessionId: childSessionId,
            mode: mode,
            text: text,
            images: [],
            timeZone: timeZone
        )
        try await rpcVoid(method: "session/prompt", args: ["request": request])
    }
}
