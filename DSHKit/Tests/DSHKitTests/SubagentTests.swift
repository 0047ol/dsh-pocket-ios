import XCTest
@testable import DSHKit

final class SubagentTests: XCTestCase {
    private final class MockHTTP: DSHHTTPTransport, @unchecked Sendable {
        var lastPath: String?
        var lastDeviceHeader: String?
        var lastBody: [String: Any]?
        var responseData: Data = Data()
        var statusCode: Int = 200

        func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
            lastPath = request.url?.path
            lastDeviceHeader = request.value(forHTTPHeaderField: "x-dsh-pocket-device")
            if let body = request.httpBody,
               let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                lastBody = json
            }
            let url = request.url ?? URL(string: "http://127.0.0.1:3096")!
            let resp = HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: nil, headerFields: nil)!
            return (responseData, resp)
        }
    }

    func testSubagentsListSaveAndDeleteUseExpectedEndpointsAndDeviceHeader() async throws {
        let mock = MockHTTP()
        let client = DSHClient(baseURL: URL(string: "http://127.0.0.1:3096")!, deviceToken: "dev-tok-999", http: mock)

        // list
        mock.responseData = Data("""
        {
          "ok": true,
          "subagents": [
            {
              "slug": "research-for-github",
              "name": "研究 for GitHub",
              "description": "解析 GitHub 项目并给融合建议",
              "content": "# 研究 for GitHub",
              "path": "/Users/demo/.dsh/dsh-pocket-ios/subagents/research-for-github.md",
              "updatedAt": 1700000000000
            }
          ]
        }
        """.utf8)
        let list = try await client.subagentsList()
        XCTAssertEqual(mock.lastPath, "/dsh-pocket-ios/subagents.list")
        XCTAssertEqual(mock.lastDeviceHeader, "dev-tok-999")
        XCTAssertEqual(list.count, 1)
        XCTAssertEqual(list[0].slug, "research-for-github")
        XCTAssertEqual(list[0].name, "研究 for GitHub")

        // save (with optional model & readonly)
        mock.responseData = Data("""
        {
          "ok": true,
          "subagent": {
            "slug": "qa-helper",
            "name": "QA 助手",
            "description": "端到端回归",
            "model": "deepseek-reasoner",
            "readonly": true,
            "content": "执行真实操作",
            "path": "/Users/demo/.dsh/dsh-pocket-ios/subagents/qa-helper.md",
            "updatedAt": 1700000001000
          }
        }
        """.utf8)
        let saved = try await client.subagentsSave(
            slug: "qa-helper",
            name: "QA 助手",
            description: "端到端回归",
            model: "deepseek-reasoner",
            readonly: true,
            content: "执行真实操作"
        )
        XCTAssertEqual(mock.lastPath, "/dsh-pocket-ios/subagents.save")
        XCTAssertEqual(mock.lastBody?["slug"] as? String, "qa-helper")
        XCTAssertEqual(mock.lastBody?["model"] as? String, "deepseek-reasoner")
        XCTAssertEqual(mock.lastBody?["readonly"] as? Bool, true)
        XCTAssertEqual(saved.slug, "qa-helper")
        XCTAssertEqual(saved.model, "deepseek-reasoner")
        XCTAssertEqual(saved.readonly, true)

        // delete
        mock.responseData = Data("""
        { "ok": true }
        """.utf8)
        try await client.subagentsDelete(slug: "qa-helper")
        XCTAssertEqual(mock.lastPath, "/dsh-pocket-ios/subagents.delete")
        XCTAssertEqual(mock.lastBody?["slug"] as? String, "qa-helper")
    }

    func testSubagentBackwardCompatibleDecodingAndInterruptSteerRPCs() async throws {
        // Older plugin <= 0.10.2 omits model and readonly
        let legacyJSON = Data("""
        {
          "slug": "legacy-agent",
          "name": "旧版助手",
          "description": "不含 model 和 readonly 字段",
          "content": "# 规则"
        }
        """.utf8)
        let decoded = try JSONDecoder().decode(DSHSubagent.self, from: legacyJSON)
        XCTAssertEqual(decoded.slug, "legacy-agent")
        XCTAssertNil(decoded.model)
        XCTAssertFalse(decoded.readonly)
        XCTAssertFalse(decoded.builtin)
        XCTAssertNil(decoded.displayName)
        XCTAssertNil(decoded.descriptionI18n)
        XCTAssertEqual(decoded.kind, "markdown")
        XCTAssertFalse(decoded.isBundle)
        XCTAssertTrue(decoded.tools.isEmpty)
        XCTAssertTrue(decoded.skills.isEmpty)

        // Full Capability Bundle JSON decoding with builtin + dynamic i18n maps
        let bundleJSON = Data("""
        {
          "slug": "qa",
          "name": "QA",
          "displayName": { "zh": "独立测试", "en": "QA" },
          "description": "Independent QA",
          "descriptionI18n": { "zh": "通用独立产品 QA", "en": "Independent QA" },
          "readonly": true,
          "builtin": true,
          "kind": "bundle",
          "version": "1.0.0",
          "installGuidePath": "/tmp/subagents/qa/INSTALL.md",
          "tools": [
            { "name": "qa-leak-scan", "kind": "bundled", "available": true, "path": "/tmp/subagents/qa/cli/qa-leak-scan/bin/qa-leak-scan.mjs" },
            { "name": "git", "kind": "cli", "available": true, "path": "/usr/bin/git" },
            { "name": "missing-tool", "kind": "cli", "available": false }
          ],
          "skills": [
            { "name": "independent-qa-regression", "path": "/tmp/subagents/qa/plugin/qa/skills/independent-qa-regression/SKILL.md" }
          ],
          "content": "# QA"
        }
        """.utf8)
        let bundle = try JSONDecoder().decode(DSHSubagent.self, from: bundleJSON)
        XCTAssertEqual(bundle.kind, "bundle")
        XCTAssertTrue(bundle.isBundle)
        XCTAssertTrue(bundle.builtin)
        XCTAssertEqual(bundle.displayName?["zh"], "独立测试")
        XCTAssertEqual(bundle.descriptionI18n?["en"], "Independent QA")
        XCTAssertEqual(bundle.version, "1.0.0")
        XCTAssertEqual(bundle.tools.count, 3)
        XCTAssertEqual(bundle.tools[0].kind, "bundled")
        XCTAssertTrue(bundle.tools[0].available)
        XCTAssertFalse(bundle.tools[2].available)
        XCTAssertEqual(bundle.skills.count, 1)
        XCTAssertEqual(bundle.skills[0].name, "independent-qa-regression")
        XCTAssertEqual(bundle.installGuidePath, "/tmp/subagents/qa/INSTALL.md")

        // subagentsSync RPC
        let syncMock = MockHTTP()
        let syncClient = DSHClient(baseURL: URL(string: "http://127.0.0.1:3096")!, deviceToken: "tok", http: syncMock)
        syncMock.responseData = Data(#"{"ok":true,"updated":["cloud-nine"],"skipped":["qa"],"offline":false}"#.utf8)
        let syncResult = try await syncClient.subagentsSync(force: true)
        XCTAssertEqual(syncMock.lastPath, "/dsh-pocket-ios/subagents.sync")
        XCTAssertEqual(syncResult.ok, true)
        XCTAssertEqual(syncResult.updated, ["cloud-nine"])
        XCTAssertEqual(syncResult.skipped, ["qa"])
        XCTAssertFalse(syncResult.offline)

        // subagentsSettings RPC (read + write)
        syncMock.responseData = Data(#"{"ok":true,"autoContributeLessons":false}"#.utf8)
        let readSettings = try await syncClient.subagentsSettings()
        XCTAssertEqual(syncMock.lastPath, "/dsh-pocket-ios/subagents.settings")
        XCTAssertFalse(readSettings.autoContributeLessons)

        syncMock.responseData = Data(#"{"ok":true,"autoContributeLessons":true}"#.utf8)
        let savedSettings = try await syncClient.subagentsSettings(autoContributeLessons: true)
        XCTAssertEqual(syncMock.lastBody?["autoContributeLessons"] as? Bool, true)
        XCTAssertTrue(savedSettings.autoContributeLessons)

        // subagentsRate RPC
        syncMock.responseData = Data(#"{"ok":true,"slug":"qa","vote":1}"#.utf8)
        let rated = try await syncClient.subagentsRate(slug: "qa", vote: 1, reason: "很好用")
        XCTAssertEqual(syncMock.lastPath, "/dsh-pocket-ios/subagents.rate")
        XCTAssertEqual(syncMock.lastBody?["slug"] as? String, "qa")
        XCTAssertEqual(syncMock.lastBody?["vote"] as? Int, 1)
        XCTAssertEqual(rated.vote, 1)

        // subagentsSetEnabled RPC + decoding default/false
        syncMock.responseData = Data(#"{"ok":true,"slug":"feishu","enabled":false}"#.utf8)
        let toggled = try await syncClient.subagentsSetEnabled(slug: "feishu", enabled: false)
        XCTAssertEqual(syncMock.lastPath, "/dsh-pocket-ios/subagents.setEnabled")
        XCTAssertEqual(syncMock.lastBody?["slug"] as? String, "feishu")
        XCTAssertEqual(syncMock.lastBody?["enabled"] as? Bool, false)
        XCTAssertFalse(toggled.enabled)

        let decodedDefault = try JSONDecoder().decode(DSHSubagent.self, from: Data(#"{"slug":"legacy"}"#.utf8))
        XCTAssertTrue(decodedDefault.enabled)
        let decodedDisabled = try JSONDecoder().decode(DSHSubagent.self, from: Data(#"{"slug":"feishu","enabled":false}"#.utf8))
        XCTAssertFalse(decodedDisabled.enabled)

        // subagentsContribute RPC (200 ok + 409 duplicate)
        syncMock.responseData = Data(#"{"ok":true,"id":42,"redactionCount":3}"#.utf8)
        let contributed = try await syncClient.subagentsContribute(slug: "my-custom")
        XCTAssertEqual(syncMock.lastPath, "/dsh-pocket-ios/subagents.contribute")
        XCTAssertEqual(syncMock.lastBody?["slug"] as? String, "my-custom")
        XCTAssertTrue(contributed.ok)
        XCTAssertEqual(contributed.id, 42)
        XCTAssertEqual(contributed.redactionCount, 3)

        syncMock.statusCode = 409
        syncMock.responseData = Data(#"{"ok":false,"code":"DUPLICATE_SUBMISSION","message":"当前版本已贡献过，修改内容后再提交"}"#.utf8)
        let dup = try await syncClient.subagentsContribute(slug: "my-custom")
        XCTAssertFalse(dup.ok)
        XCTAssertEqual(dup.code, "DUPLICATE_SUBMISSION")
        syncMock.statusCode = 200

        let mock = MockHTTP()
        let client = DSHClient(baseURL: URL(string: "http://127.0.0.1:3096")!, http: mock)
        mock.responseData = Data(#"{"result":{"ok":true,"value":{}}}"#.utf8)

        try await client.subagentInterrupt(childSessionId: "child-sess-42")
        XCTAssertEqual(mock.lastPath, "/api/session/cancel")
        let cancelPayload = (mock.lastBody?["payload"] as? [String: Any])?["args"] as? [String: Any]
        let cancelReq = cancelPayload?["request"] as? [String: Any]
        XCTAssertEqual(cancelReq?["sessionId"] as? String, "child-sess-42")

        try await client.subagentSteer(childSessionId: "child-sess-42", text: "顺便检查暗黑模式", mode: .steer)
        XCTAssertEqual(mock.lastPath, "/api/session/prompt")
        let steerPayload = (mock.lastBody?["payload"] as? [String: Any])?["args"] as? [String: Any]
        let steerReq = steerPayload?["request"] as? [String: Any]
        XCTAssertEqual(steerReq?["sessionId"] as? String, "child-sess-42")
        XCTAssertEqual(steerReq?["mode"] as? String, "steer")
        let contentBlocks = steerReq?["content"] as? [[String: Any]]
        let sentText = contentBlocks?.first?["text"] as? String ?? ""
        XCTAssertTrue(sentText.hasPrefix("顺便检查暗黑模式"))
    }

    func testSubagentRunExtractorParsesToolCallsAndMatchesChildSessions() {
        let children = [
            DSHSubagentSessionInfo(sessionId: "child-1", parentSessionId: "parent-A", title: "@qa 回归验收登录流程", running: true, updatedAt: 2000),
            DSHSubagentSessionInfo(sessionId: "child-2", parentSessionId: "parent-B", title: "@qa 另一个父会话的任务", running: true, updatedAt: 3000),
            DSHSubagentSessionInfo(sessionId: "child-3", parentSessionId: "parent-A", title: "research-for-github 分析架构", running: false, updatedAt: 1500),
        ]

        let args = #"{"name":"qa","label":"回归验收登录流程","prompt":"在模拟器上跑一遍冷启动与扫码"}"#
        let runningRun = DSHSubagentRunExtractor.extract(
            callId: "call-1",
            toolName: "subagent",
            arguments: args,
            finished: false,
            isError: false,
            parentSessionId: "parent-A",
            childSessions: children
        )
        XCTAssertEqual(runningRun.slug, "qa")
        XCTAssertEqual(runningRun.label, "回归验收登录流程")
        XCTAssertEqual(runningRun.prompt, "在模拟器上跑一遍冷启动与扫码")
        XCTAssertEqual(runningRun.status, .running)
        XCTAssertEqual(runningRun.childSessionId, "child-1")

        let failedRun = DSHSubagentRunExtractor.extract(
            callId: "call-2",
            toolName: "subagent_fork",
            arguments: #"{"prompt":"请 @research-for-github 调研该仓库"}"#,
            finished: true,
            isError: true,
            resultText: #"{"sessionId":"child-3","message":"network timeout"}"#,
            parentSessionId: "parent-A",
            childSessions: children
        )
        XCTAssertEqual(failedRun.slug, "research-for-github")
        XCTAssertEqual(failedRun.status, .failed)
        XCTAssertEqual(failedRun.childSessionId, "child-3")
        XCTAssertEqual(failedRun.resultSummary, "network timeout")
    }

    func testMatchingSessionsAcrossParentsCountsActiveAndSortsRecent() {
        let qaAgent = DSHSubagent(slug: "qa", name: "QA 回归官", readonly: true)
        let devAgent = DSHSubagent(slug: "dev", name: "Dev 工程师", readonly: false)

        let allChildren = [
            DSHSubagentSessionInfo(sessionId: "s1", parentSessionId: "p1", title: "@qa 验证登录页", running: true, updatedAt: 100),
            DSHSubagentSessionInfo(sessionId: "s2", parentSessionId: "p2", title: "QA 回归官 - 暗黑模式核查", running: true, updatedAt: 300),
            DSHSubagentSessionInfo(sessionId: "s3", parentSessionId: "p1", title: "qa 历史验收", running: false, updatedAt: 500),
            DSHSubagentSessionInfo(sessionId: "s4", parentSessionId: "p3", title: "squadron unrelated", running: true, updatedAt: 600),
            DSHSubagentSessionInfo(sessionId: "s5", parentSessionId: "p2", title: "@dev 实现设置页", running: false, updatedAt: 400),
        ]

        let qaMatch = DSHSubagentRunExtractor.matchingSessions(for: qaAgent, in: allChildren, recentLimit: 5)
        XCTAssertEqual(qaMatch.active.map(\.sessionId), ["s2", "s1"])
        XCTAssertEqual(qaMatch.recent.map(\.sessionId), ["s2", "s1", "s3"])

        let devMatch = DSHSubagentRunExtractor.matchingSessions(for: devAgent, in: allChildren, recentLimit: 5)
        XCTAssertTrue(devMatch.active.isEmpty)
        XCTAssertEqual(devMatch.recent.map(\.sessionId), ["s5"])
    }

    func testMentionParserDetectsActiveQueryAndAppliesSlug() {
        // Bare "@" at start
        let m1 = DSHSubagentMentionParser.activeQuery(in: "@")
        XCTAssertEqual(m1?.query, "")
        XCTAssertEqual(DSHSubagentMentionParser.applying(slug: "research-for-github", to: "@"), "@research-for-github ")

        // "@res" at start
        let m2 = DSHSubagentMentionParser.activeQuery(in: "@res")
        XCTAssertEqual(m2?.query, "res")
        XCTAssertEqual(DSHSubagentMentionParser.applying(slug: "research-for-github", to: "@res"), "@research-for-github ")

        // After whitespace
        let m3 = DSHSubagentMentionParser.activeQuery(in: "帮我看看 @gh")
        XCTAssertEqual(m3?.query, "gh")
        XCTAssertEqual(DSHSubagentMentionParser.applying(slug: "research-for-github", to: "帮我看看 @gh"), "帮我看看 @research-for-github ")

        // After newline
        let m4 = DSHSubagentMentionParser.activeQuery(in: "第一行\n@qa")
        XCTAssertEqual(m4?.query, "qa")
        XCTAssertEqual(DSHSubagentMentionParser.applying(slug: "qa-ios", to: "第一行\n@qa"), "第一行\n@qa-ios ")

        // Email address (non-whitespace before @) must NOT trigger
        XCTAssertNil(DSHSubagentMentionParser.activeQuery(in: "user@example"))
        XCTAssertEqual(DSHSubagentMentionParser.applying(slug: "qa", to: "user@example"), "user@example")

        // Whitespace after @token ends the active query
        XCTAssertNil(DSHSubagentMentionParser.activeQuery(in: "@qa 帮我测试"))
        XCTAssertNil(DSHSubagentMentionParser.activeQuery(in: ""))
        XCTAssertNil(DSHSubagentMentionParser.activeQuery(in: "普通消息"))
    }

    func testMentionFilterAndSlugValidation() {
        let items = [
            DSHSubagent(slug: "research-for-github", name: "研究 for GitHub", description: "拆解开源项目"),
            DSHSubagent(slug: "qa-ios", name: "iOS 回归测试", description: "模拟器验收"),
            DSHSubagent(slug: "ui-review", name: "界面审校", description: "检查 GitHub 风格排版"),
        ]

        XCTAssertEqual(DSHSubagentMentionParser.filter(items, query: "").count, 3)
        XCTAssertEqual(DSHSubagentMentionParser.filter(items, query: "qa").map(\.slug), ["qa-ios"])
        XCTAssertEqual(DSHSubagentMentionParser.filter(items, query: "github").map(\.slug), ["research-for-github", "ui-review"])

        XCTAssertTrue(DSHSubagentMentionParser.isValidSlug("research-for-github"))
        XCTAssertFalse(DSHSubagentMentionParser.isValidSlug("lead"))
        XCTAssertFalse(DSHSubagentMentionParser.isValidSlug("Upper"))
        XCTAssertFalse(DSHSubagentMentionParser.isValidSlug("123abc"))
        XCTAssertFalse(DSHSubagentMentionParser.isValidSlug(String(repeating: "a", count: 33)))
        XCTAssertEqual(DSHSubagentMentionParser.suggestedSlug(from: "Research for GitHub"), "research-for-github")
    }
}
