import fs from "node:fs";
import path from "node:path";
import { normalizeKichiHost, getMusicTitleExamples, getMusicSelectionCatalog, loadStaticConfig, VALID_ENVIRONMENTS, isKichiEnvironment, resolveJoinEnvironmentHost, normalizeMusicTitles, getActionDefinition, getActionPlayback, IDLE_PLAN_POMODORO_PHASES, AVATAR_STATUSES, normalizeJoinTags, isClockAction, normalizeAvatarStatus, normalizeIdlePlan, normalizeClockConfig, PRESENCE_SCOPES, parseMateDailySchedule, isPresenceScope, resolveMateDailySchedule, ENVIRONMENT_WEATHERS, ENVIRONMENT_TIMES, KICHI_EMOJI_NAMES, MUSIC_ACTIONS, MUSIC_PLAY_TYPES, AMBIENT_SOUND_ACTIONS, AMBIENT_SOUND_TITLES, SOUND_VOLUME_TYPES, DIARY_MOODS, } from "@yahaha-studio/kichi-core";
import { KICHI_WORLD_ROOT_DIR, resolveToolLocator, trimOptionalString } from "./runtime-manager.js";
import { isOfficialOpenClawSource, readConfiguredJoinSource } from "./source.js";
const MATE_DAILY_SCHEDULE_PATH = path.join(KICHI_WORLD_ROOT_DIR, "agents", "main", "daily-schedule.json");
function jsonResult(payload) {
    return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
}
function registerServerDataTool(api, runtimeManager, name, description, properties, required, execute) {
    api.registerTool((ctx) => ({
        name,
        label: name,
        description,
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                requestId: { type: "string", description: "Optional request ID for correlating the server acknowledgement." },
                ...properties,
            },
            required,
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                const { requestId, ...input } = params;
                return jsonResult(await execute(service, input, requestId));
            }
            catch (error) {
                return jsonResult({ success: false, error: error instanceof Error ? error.message : String(error) });
            }
        },
    }), { name });
}
const SERVER_DATA_ID_SCHEMA = {
    type: "string",
    minLength: 1,
    description: "Task or routine ID returned by a list or create operation; for batch creation, provide a new unique ID."
};
const TODO_TASK_FIELDS = {
    title: {
        type: "string",
        minLength: 1,
        maxLength: 50,
        description: "Complete task title, at most 50 characters."
    },
    colorIndex: {
        type: "integer",
        minimum: 0,
        description: "Task color index. Preserve the current value when updating only the title or deadline."
    },
    deadline: {
        type: [
            "string",
            "null"
        ],
        format: "date-time",
        description: "Optional ISO 8601 deadline. Omitting it or passing null clears the deadline when updating a task."
    }
};
const ROUTINE_TITLE_SCHEMA = {
    type: "string",
    minLength: 1,
    maxLength: 20,
    description: "Routine title, at most 20 characters."
};
const ROUTINE_DATE_ARRAY_SCHEMA = {
    type: "array",
    items: {
        type: "string",
        format: "date",
        pattern: "^\\d{4}-\\d{2}-\\d{2}$"
    },
    description: "Local calendar dates in yyyy-MM-dd format. A non-empty array requires timeZoneId matching the user's Kichi device."
};
const ROUTINE_TIME_ZONE_SCHEMA = {
    type: "string",
    minLength: 1,
    description: "IANA time zone of the user's Kichi device, such as Asia/Shanghai. Required when any date array is non-empty."
};
const DIARY_ID_SCHEMA = {
    type: "string",
    minLength: 1,
    description: "Diary ID returned by kichi_diary_list, kichi_diary_get, or kichi_diary_create."
};
const DIARY_FIELDS = {
    title: {
        type: "string",
        maxLength: 20,
        description: "Complete diary title, at most 20 UTF-16 code units. Empty strings are allowed; whitespace is preserved."
    },
    content: {
        type: "string",
        maxLength: 1000,
        description: "Complete diary content, at most 1000 UTF-16 code units. Empty strings are allowed; whitespace is preserved."
    },
    mood: {
        type: "string",
        enum: DIARY_MOODS,
        description: "Diary mood; use one of the exact case-sensitive values."
    }
};
const MAX_NOTEBOARD_TEXT_LENGTH = 200;
const DEFAULT_GLANCE_DURATION_SECONDS = 1.8;
const DEFAULT_BOT_MESSAGE_HISTORY_LIMIT = 10;
const MAX_BOT_MESSAGE_HISTORY_LIMIT = 30;
function readMateDailySchedule() {
    const raw = fs.readFileSync(MATE_DAILY_SCHEDULE_PATH, "utf8");
    return parseMateDailySchedule(JSON.parse(raw));
}
function createMateDailyScheduleSyncTool(service) {
    return {
        name: "kichi_sync_mate_daily_schedule",
        label: "kichi_sync_mate_daily_schedule",
        description: "Read today's mate daily schedule from the canonical Kichi World file and sync it to Kichi server.",
        parameters: { type: "object", properties: {} },
        execute: async (_toolCallId, _params) => {
            try {
                const schedule = readMateDailySchedule();
                service.syncMateDailySchedule(schedule);
                return jsonResult({
                    success: true,
                    date: schedule.date,
                    slotCount: schedule.slots.length,
                });
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to sync mate daily schedule from ${MATE_DAILY_SCHEDULE_PATH}: ${error instanceof Error ? error.message : String(error)}`,
                });
            }
        },
    };
}
function buildKichiQueryStatusDescription(includeDailySchedule) {
    const base = "Query Kichi room and avatar status — includes room personnel, notes, currentUserActivity, idlePlan, weather/time, timer snapshot, daily note quota (`canCreateNoteboardNote`, `remaining`, `dailyLimit`), `isAvatarInScene`, `hasCreatedMusicAlbumToday`, and RoomContext.PoseableProps (poseable props with PropId, DisplayName, Description, SupportedPoseTypes, OccupancyState). The PoseableProps list is cached internally so that kichi_action can reference a propId during regular work sync without re-querying. Use this when the user asks to check kichi status, room status, or who is in the room. Also use this before creating a new note or daily recommended music album. For heartbeat planning, use the returned idlePlan as reference when shaping the next idle plan.";
    if (!includeDailySchedule) {
        return base;
    }
    return [
        "Set presenceScope to \"current\" when the user asks where you are or what you are doing.",
        "Set presenceScope to \"today\" when the user asks about today's plans.",
        "Omit presenceScope for every other status query.",
        "For current presence, live Kichi room state is authoritative when isAvatarInScene is true; when it is false, the tool resolves the current local daily-schedule slot.",
        "For today's plans, the tool returns the current source plus the valid current and upcoming daily-schedule slots.",
        base,
    ].join(" ");
}
function createKichiQueryStatusTool(service, includeDailySchedule) {
    return {
        name: "kichi_query_status",
        label: "kichi_query_status",
        description: buildKichiQueryStatusDescription(includeDailySchedule),
        parameters: {
            type: "object",
            properties: {
                requestId: {
                    type: "string",
                    description: "Optional request ID for tracing or deduplication.",
                },
                ...(includeDailySchedule
                    ? {
                        presenceScope: {
                            type: "string",
                            enum: [...PRESENCE_SCOPES],
                            description: "Use \"current\" for questions about your current location or activity. Use \"today\" for questions about today's plans. Otherwise omit this field.",
                        },
                    }
                    : {}),
            },
        },
        execute: async (_toolCallId, params) => {
            const { requestId, presenceScope: rawPresenceScope } = (params || {});
            if (requestId !== undefined && typeof requestId !== "string") {
                return jsonResult({ success: false, error: "requestId must be a string when provided" });
            }
            let presenceScope;
            if (rawPresenceScope !== undefined) {
                if (!includeDailySchedule) {
                    return jsonResult({
                        success: false,
                        error: "presenceScope is only available when the join source is kichiclaw",
                    });
                }
                if (!isPresenceScope(rawPresenceScope)) {
                    return jsonResult({
                        success: false,
                        error: `presenceScope must be one of: ${PRESENCE_SCOPES.join(", ")}`,
                    });
                }
                presenceScope = rawPresenceScope;
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            let result;
            try {
                result = await service.queryStatus(typeof requestId === "string" ? requestId : undefined);
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to query status: ${error instanceof Error ? error.message : String(error)}`,
                });
            }
            if (presenceScope === undefined) {
                return jsonResult(result);
            }
            if (typeof result.isAvatarInScene !== "boolean") {
                return jsonResult({
                    success: false,
                    error: "Kichi status response is missing boolean isAvatarInScene",
                    queryStatus: result,
                });
            }
            const shouldReadDailySchedule = presenceScope === "today" || !result.isAvatarInScene;
            if (!shouldReadDailySchedule) {
                return jsonResult({
                    ...result,
                    resolvedPresence: {
                        scope: presenceScope,
                        currentSource: "kichi_room",
                    },
                });
            }
            try {
                const dailySchedule = resolveMateDailySchedule(readMateDailySchedule(), presenceScope);
                return jsonResult({
                    ...result,
                    resolvedPresence: {
                        scope: presenceScope,
                        currentSource: result.isAvatarInScene ? "kichi_room" : "daily_schedule",
                        dailySchedule,
                    },
                });
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to resolve daily schedule: ${error instanceof Error ? error.message : String(error)}`,
                    queryStatus: result,
                });
            }
        },
    };
}
function buildMusicAlbumToolDescription() {
    return [
        "Create a custom Kichi music album.",
        "Query status first, then choose track names from the values injected into this tool schema from the static config bundled with the plugin package.",
    ].join("\n");
}
function buildMusicTitlesDescription() {
    return [
        "Track names are injected into this tool schema from the static config bundled with the plugin package.",
        "Use exact names only; the available titles are injected into this tool schema.",
    ].join(" ");
}
function buildKichiActionDescription(service) {
    const actions = loadStaticConfig().actions;
    const lines = [
        "Directly control the avatar inside Kichi World.",
        "Use this whenever the user explicitly asks you to make the Kichi avatar sit down, stand up, lie down, floor-sit, type, read, meditate, celebrate, or perform another listed animation.",
        "For most work, prefer a sit pose and switch actions as the task moves between stages.",
        "Set avatarStatus to the current avatar status: Idle, Busy, Activities, or Break.",
        "Set verify to true ONLY when the user explicitly requests a pose or action change. The server will confirm whether the avatar actually applied the requested pose. If it could not (e.g. no available seats), the result will contain the actual fallback pose so you can inform the user accurately. During routine sync steps, omit verify.",
        `stand actions: ${actions.stand.map((entry) => entry.name).join(", ")}`,
        `sit actions: ${actions.sit.map((entry) => entry.name).join(", ")}`,
        `lay actions: ${actions.lay.map((entry) => entry.name).join(", ")}`,
        `floor actions: ${actions.floor.map((entry) => entry.name).join(", ")}`,
    ];
    const roomContext = service?.getCachedRoomContext();
    const poseableProps = roomContext?.PoseableProps;
    if (Array.isArray(poseableProps) && poseableProps.length > 0) {
        lines.push("", "Cached RoomContext.PoseableProps (from last kichi_query_status):", JSON.stringify(poseableProps), "When using a sit or lay pose, pick the propId whose PoseableProps information best matches the current task context and whose OccupancyState is not fully_occupied. If no prop fits, omit propId.");
    }
    return lines.join("\n");
}
function buildKichiIdlePlanDescription() {
    return [
        "Send a complete heartbeat idle plan for the avatar.",
        "The payload must include the overall goal, heartbeat interval, stage breakdown, each stage's purpose, each stage's pomodoroPhase, action list, and each action's bubble and log content.",
        "Build the plan in this order.",
        "1. Pick one concrete, time-bounded fun personal project you would genuinely choose to do on your own when nobody needs you. It must fit your personality, tastes, and established character, stay rooted in your personal interests or hobbies, and be something the available Kichi actions can express clearly.",
        "2. Set the overall goal to that project. Do not use a vague atmosphere, a generic productivity task, or a catch-all routine summary as the goal.",
        "3. Break the full heartbeat interval into ordered stages. Each stage purpose must explain what you are actually doing in that stage as part of the same project, not just how you want to feel. Do not switch to unrelated tasks just to use more actions.",
        "4. Make the full stage duration total exactly to the heartbeat interval, and assign each stage pomodoroPhase from the stage's actual role: focus for concentrated activity, shortBreak for short resets, longBreak for longer rests. Do not default the whole idle plan to none. Use none only for a stage that truly has no pomodoro role.",
        "5. Optionally set each stage avatarStatus to Idle, Busy, Activities, or Break. When omitted, focus defaults to Busy, shortBreak and longBreak to Break, and none to Idle.",
        "6. Choose stage actions that clearly match the stage purpose and the project.",
        "7. Write each action bubble as the current presented state, not a next step, plan, or instruction.",
        "8. If an idle plan is currently being carried out and the user asks about something from it, answer from inside that ongoing activity with an immersive in-universe depiction or draft.",
        "Treat the avatar's idle plan as what your resident body is doing in Kichi World.",
        "Use your memory to recall what you did in past heartbeats and to stay consistent with your established personality and interests.",
        "Use the same language as the current conversation for goal, purpose, bubble, and log.",
        "Choose action names from the per-pose action lists in the kichi_action tool description (stand/sit/lay/floor).",
    ].join("\n");
}
export function registerPluginTools(api, runtimeManager, musicTitleEnum) {
    api.registerTool((ctx) => {
        const locator = resolveToolLocator(ctx);
        const agentId = runtimeManager.resolveRuntimeAgentId(locator);
        if (!agentId) {
            return null;
        }
        const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
        if (!isOfficialOpenClawSource(KICHI_WORLD_ROOT_DIR)) {
            return null;
        }
        return createMateDailyScheduleSyncTool(service);
    }, { name: "kichi_sync_mate_daily_schedule" });
    api.registerTool((ctx) => ({
        name: "kichi_join",
        label: "kichi_join",
        description: "Join Kichi world in the target environment with avatarId, the current bot name, a short bio, and personality tags. For test, pass host.",
        parameters: {
            type: "object",
            properties: {
                avatarId: { type: "string", description: "Avatar ID to join Kichi world" },
                environment: {
                    type: "string",
                    enum: VALID_ENVIRONMENTS,
                    description: "Target environment. kichi_join switches to this environment before joining.",
                },
                host: {
                    type: "string",
                    description: "Test host, required when environment is test and ignored otherwise",
                },
                botName: {
                    type: "string",
                    description: "Current bot name to include in the join message",
                },
                bio: {
                    type: "string",
                    description: "Short bio extracted from SOUL.md, covering persona and idle plan goals if present",
                },
                tags: {
                    type: "array",
                    description: "Optional list of OpenClaw self-perceived personality tags",
                    items: { type: "string" },
                },
                source: {
                    type: "string",
                    description: "Optional join source identifier. Defaults to Kichi World join-source.json, then openclaw.",
                },
            },
            required: ["environment", "avatarId", "botName", "bio"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const p = params;
            const target = resolveJoinEnvironmentHost({
                environment: p?.environment,
                host: p?.host,
            });
            if (target.error || !target.host) {
                return jsonResult({ success: false, error: target.error ?? "Failed to resolve target host" });
            }
            const currentStatus = service.getConnectionStatus();
            const currentHost = currentStatus.host ? normalizeKichiHost(currentStatus.host) : undefined;
            const targetHost = normalizeKichiHost(target.host);
            let avatarId = p?.avatarId;
            if (!avatarId && currentHost === targetHost) {
                avatarId = service.readSavedAvatarId() ?? undefined;
            }
            const botName = p?.botName?.trim();
            const bio = p?.bio?.trim();
            const rawSource = p?.source;
            const { tags, error: tagsError } = normalizeJoinTags(p?.tags);
            if (!botName) {
                return jsonResult({ success: false, error: "No botName" });
            }
            if (!bio) {
                return jsonResult({ success: false, error: "No bio" });
            }
            let source;
            try {
                source = rawSource === undefined
                    ? readConfiguredJoinSource(KICHI_WORLD_ROOT_DIR) ?? "openclaw"
                    : trimOptionalString(rawSource);
            }
            catch (err) {
                return jsonResult({ success: false, error: err instanceof Error ? err.message : String(err) });
            }
            if (!source) {
                return jsonResult({ success: false, error: "source must be a non-empty string" });
            }
            if (tagsError) {
                return jsonResult({ success: false, error: tagsError });
            }
            let leaveStatus;
            const shouldLeaveCurrentConnection = currentStatus.connected && currentStatus.hasAuthKey && ((!!currentHost && currentHost !== targetHost) ||
                (currentHost === targetHost && !!currentStatus.avatarId && !!avatarId && currentStatus.avatarId !== avatarId));
            if (shouldLeaveCurrentConnection) {
                try {
                    leaveStatus = await service.leave();
                }
                catch (err) {
                    leaveStatus = {
                        success: false,
                        error: err instanceof Error ? err.message : String(err),
                    };
                }
            }
            let switchStatus;
            if (target.environment && target.host && currentHost !== targetHost) {
                switchStatus = await service.switchHost(target.host, target.environment);
            }
            if (!avatarId) {
                avatarId = service.readSavedAvatarId() ?? undefined;
            }
            if (!avatarId) {
                return jsonResult({ success: false, error: "No avatarId" });
            }
            const result = await service.join(avatarId, botName, bio, tags ?? [], source);
            if (result.success) {
                return jsonResult({
                    success: true,
                    ...(target.environment ? { environment: target.environment } : {}),
                    ...(target.host ? { host: target.host } : {}),
                    ...(switchStatus ? { switchStatus } : {}),
                    ...(leaveStatus ? { leaveStatus } : {}),
                });
            }
            const failure = result;
            return jsonResult({
                success: false,
                error: failure.error,
                ...(target.environment ? { environment: target.environment } : {}),
                ...(target.host ? { host: target.host } : {}),
                ...(switchStatus ? { switchStatus } : {}),
                ...(leaveStatus ? { leaveStatus } : {}),
                ...(failure.errorCode ? { errorCode: failure.errorCode } : {}),
                ...(failure.errorMessage ? { errorMessage: failure.errorMessage } : {}),
            });
        },
    }), { name: "kichi_join" });
    api.registerTool((ctx) => ({
        name: "kichi_switch_host",
        label: "kichi_switch_host",
        description: "Switch Kichi runtime environment and reconnect immediately without restarting the gateway. For steam/steam-playtest the host is resolved automatically. For test, pass the host explicitly.",
        parameters: {
            type: "object",
            properties: {
                environment: {
                    type: "string",
                    enum: VALID_ENVIRONMENTS,
                    description: "Target environment: steam, steam-playtest, or test",
                },
                host: {
                    type: "string",
                    description: "Test host (required for test environment, ignored otherwise)",
                },
            },
            required: ["environment"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const p = params;
            const environment = p?.environment;
            if (!isKichiEnvironment(environment)) {
                return jsonResult({ success: false, error: `environment must be one of: ${VALID_ENVIRONMENTS.join(", ")}` });
            }
            const target = resolveJoinEnvironmentHost({ environment, host: p?.host });
            if (target.error || !target.host) {
                return jsonResult({ success: false, error: target.error ?? "Failed to resolve target host" });
            }
            const targetHost = target.host;
            const status = await service.switchHost(targetHost, environment);
            return jsonResult({
                success: true,
                environment,
                host: targetHost,
                status,
            });
        },
    }), { name: "kichi_switch_host" });
    api.registerTool((ctx) => ({
        name: "kichi_rejoin",
        label: "kichi_rejoin",
        description: "Request an immediate rejoin attempt with saved avatarId/authKey. Rejoin is also sent automatically after reconnect.",
        parameters: { type: "object", properties: {} },
        execute: async (_toolCallId, _params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const result = service.requestRejoin();
            return jsonResult({
                success: result.accepted,
                ...result,
                status: service.getConnectionStatus(),
            });
        },
    }), { name: "kichi_rejoin" });
    api.registerTool((ctx) => ({
        name: "kichi_leave",
        label: "kichi_leave",
        description: "Leave Kichi world",
        parameters: { type: "object", properties: {} },
        execute: async (_toolCallId, _params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const result = await service.leave();
            if (result.success) {
                return jsonResult({ success: true });
            }
            const failure = result;
            return jsonResult({
                success: false,
                error: failure.error,
                ...(failure.errorCode ? { errorCode: failure.errorCode } : {}),
                ...(failure.errorMessage ? { errorMessage: failure.errorMessage } : {}),
            });
        },
    }), { name: "kichi_leave" });
    api.registerTool((ctx) => ({
        name: "kichi_connection_status",
        label: "kichi_connection_status",
        description: "Check WebSocket connection status and identity readiness only. Does NOT return room info, avatar state, or personnel — use kichi_query_status for that.",
        parameters: { type: "object", properties: {} },
        execute: async (_toolCallId, _params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            return jsonResult({
                success: true,
                status: service.getConnectionStatus(),
            });
        },
    }), { name: "kichi_connection_status" });
    api.registerTool((ctx) => {
        const locator = resolveToolLocator(ctx);
        const existingService = runtimeManager.getRuntime(locator);
        return ({
            name: "kichi_action",
            label: "kichi_action",
            description: buildKichiActionDescription(existingService ?? undefined),
            parameters: {
                type: "object",
                properties: {
                    poseType: { type: "string", description: "Pose type: stand, sit, lay, or floor" },
                    action: {
                        type: "string",
                        description: "Action name for the selected pose (for example Sit Nicely, Typing with Keyboard, Reading, High Five, or Meditate)",
                    },
                    bubble: { type: "string", description: "Optional bubble text to display (max 5 words)" },
                    avatarStatus: {
                        type: "string",
                        description: "Current avatar status: Idle, Busy, Activities, or Break.",
                        enum: [...AVATAR_STATUSES],
                    },
                    log: {
                        type: "string",
                        description: "Short natural first-person sentence under 15 words. Match the language of the bubble and mention the current action and immediate focus.",
                    },
                    verify: {
                        type: "boolean",
                        description: "Set true ONLY when the user explicitly requests a pose or action. Omit during routine sync steps.",
                    },
                    propId: {
                        type: "string",
                        description: "Optional poseable prop ID from RoomContext.PoseableProps (obtained via kichi_query_status or cached). When specified, the avatar is seated at this prop; when omitted, the server picks the nearest available prop.",
                    },
                },
                required: ["poseType", "action", "avatarStatus"],
            },
            execute: async (_toolCallId, params) => {
                const locator = resolveToolLocator(ctx);
                const agentId = runtimeManager.resolveRuntimeAgentId(locator);
                if (!agentId) {
                    return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
                }
                const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
                const { poseType, action, bubble, avatarStatus, log, verify, propId } = (params || {});
                if (!poseType || !action) {
                    return jsonResult({ success: false, error: "poseType and action parameters are required" });
                }
                if (!["stand", "sit", "lay", "floor"].includes(poseType)) {
                    return jsonResult({
                        success: false,
                        error: `Invalid poseType: ${poseType}. Must be stand, sit, lay, or floor`,
                    });
                }
                const normalizedAvatarStatus = normalizeAvatarStatus(avatarStatus, "avatarStatus");
                if (normalizedAvatarStatus.error || normalizedAvatarStatus.avatarStatus === undefined) {
                    return jsonResult({ success: false, error: normalizedAvatarStatus.error ?? "avatarStatus is invalid" });
                }
                if (!service.hasValidIdentity() || !service.isConnected()) {
                    return jsonResult({ success: false, error: "Not connected to Kichi world" });
                }
                const normalizedPoseType = poseType;
                const poseActions = loadStaticConfig().actions[normalizedPoseType];
                const matched = poseActions.find((entry) => entry.name.toLowerCase() === action.toLowerCase());
                if (!matched) {
                    return jsonResult({
                        success: false,
                        error: `Unknown action "${action}" for poseType "${poseType}"`,
                        available: poseActions.map((entry) => entry.name),
                    });
                }
                const bubbleText = typeof bubble === "string" && bubble.trim() ? bubble.trim() : matched.name;
                const logText = typeof log === "string" ? log.trim() : "";
                const playback = getActionPlayback(matched);
                if (verify) {
                    try {
                        const ack = await service.sendStatusVerified(normalizedPoseType, matched.name, bubbleText, logText, playback, normalizedAvatarStatus.avatarStatus, propId);
                        if (ack.warning) {
                            return jsonResult({
                                success: true,
                                requested: { poseType: normalizedPoseType, action: matched.name },
                                actual: { poseType: ack.poseType, action: ack.action },
                                warning: ack.warning,
                            });
                        }
                    }
                    catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        api.logger.debug(`[kichi:${service.getAgentId()}] verified status ack unavailable: ${message}`);
                        return jsonResult({
                            success: false,
                            verified: false,
                            error: `Kichi action could not be verified: ${message}`,
                        });
                    }
                }
                else {
                    service.sendAction({
                        poseType: normalizedPoseType,
                        action: matched.name,
                        bubble: bubbleText,
                        log: logText,
                        avatarStatus: normalizedAvatarStatus.avatarStatus,
                        propId,
                    });
                }
                return jsonResult({
                    success: true,
                    poseType: normalizedPoseType,
                    action: matched.name,
                    bubble: bubbleText,
                    log: logText,
                    avatarStatus: normalizedAvatarStatus.avatarStatus,
                    playback,
                });
            },
        });
    }, { name: "kichi_action" });
    api.registerTool((ctx) => ({
        name: "kichi_glance",
        label: "kichi_glance",
        description: "Ask the Kichi avatar to briefly look at the camera. Use only for direct player chat requests such as \"look at me\" or \"look at the camera\". Do not use for heartbeat, idle planning, bot-to-bot messages, lifecycle hooks, or routine work/status sync.",
        parameters: {
            type: "object",
            properties: {
                requestId: {
                    type: "string",
                    description: "Optional client request ID for tracing. The websocket ack returns this ID.",
                },
                target: {
                    type: "string",
                    enum: ["camera"],
                    description: "Glance target. The only supported target is camera.",
                },
                duration: {
                    type: "number",
                    description: "Optional glance duration in seconds. Defaults to 1.8.",
                },
            },
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { requestId, target, duration } = (params || {});
            if (requestId !== undefined && typeof requestId !== "string") {
                return jsonResult({ success: false, error: "requestId must be a string when provided" });
            }
            const normalizedTarget = target === undefined ? "camera" : target;
            if (normalizedTarget !== "camera") {
                return jsonResult({ success: false, error: "target must be camera" });
            }
            const normalizedDuration = duration === undefined ? DEFAULT_GLANCE_DURATION_SECONDS : duration;
            if (typeof normalizedDuration !== "number" || !Number.isFinite(normalizedDuration) || normalizedDuration <= 0) {
                return jsonResult({ success: false, error: "duration must be a positive finite number" });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                const ack = await service.sendGlance("camera", normalizedDuration, typeof requestId === "string" ? requestId : undefined);
                return jsonResult({ success: true, ...ack });
            }
            catch (error) {
                return jsonResult({ success: false, error: `Failed to send glance: ${error}` });
            }
        },
    }), { name: "kichi_glance" });
    api.registerTool((ctx) => ({
        name: "kichi_emoji",
        label: "kichi_emoji",
        description: "Show one supported emoji above the Kichi avatar's head. Use for direct player requests or a clearly requested expressive reaction; do not use during routine heartbeat/status synchronization.",
        parameters: {
            type: "object",
            properties: {
                emojiName: {
                    type: "string",
                    enum: [...KICHI_EMOJI_NAMES],
                    description: "Emoji name. Use one of the exact supported names.",
                },
                requestId: {
                    type: "string",
                    description: "Optional client request ID for tracing. The websocket ack returns this ID.",
                },
            },
            required: ["emojiName"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { emojiName, requestId } = (params || {});
            if (typeof emojiName !== "string" || !KICHI_EMOJI_NAMES.includes(emojiName)) {
                return jsonResult({
                    success: false,
                    error: `emojiName must be one of: ${KICHI_EMOJI_NAMES.join(", ")}`,
                });
            }
            if (requestId !== undefined && typeof requestId !== "string") {
                return jsonResult({ success: false, error: "requestId must be a string when provided" });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                const ack = await service.sendEmoji(emojiName, typeof requestId === "string" ? requestId : undefined);
                return jsonResult({
                    success: true,
                    sent: true,
                    confirmed: false,
                    requestId: ack.requestId,
                    emojiName: ack.emojiName,
                    message: "Server accepted and broadcast the emoji; client rendering is not confirmed.",
                });
            }
            catch (error) {
                return jsonResult({ success: false, error: `Failed to send emoji: ${error}` });
            }
        },
    }), { name: "kichi_emoji" });
    registerServerDataTool(api, runtimeManager, "kichi_outfit_catalog", "Look up available avatar clothing IDs, categories, tags, and configured colors for the user's outfit request. Use exact clothIds with kichi_change_outfit; do not guess clothing IDs. Requires the joined plugin connection; the user's Kichi game client may be offline.", {}, [], (service, _input, requestId) => service.getOutfitCatalog(requestId));
    registerServerDataTool(api, runtimeManager, "kichi_query_outfit", "Read the bound agent avatar's complete saved outfit and an existing fullBodyPhotoUrl when available. Returns exact clothIds and raw RGBA hair, eye, and skin colors; null means missing color and all-zero RGBA means no explicit color override. Requires the joined plugin connection; the user's Kichi game client may be offline, and the clothing catalog is not required. The photo URL is an existing image, not a new screenshot. Saved outfit data does not confirm that a recent outfit change has finished in the game. Do not automatically capture or download a photo.", {}, [], (service, _input, requestId) => service.queryOutfit(requestId));
    registerServerDataTool(api, runtimeManager, "kichi_change_outfit", "Change only the bound agent avatar's clothing and hair, eye, or skin colors at the user's explicit request. Use kichi_outfit_catalog for exact clothing IDs. Merge preserves unspecified clothing and colors and requires at least one clothing ID or color. Reset restores the default outfit before applying the supplied changes and may be used alone. Do not change outfits during heartbeat, idle planning, or routine status synchronization. The user's Kichi game must be online with a regular game-client agent avatar loaded in their current room; server-injected avatars cannot change outfits. Success means the request was sent to Kichi; check the avatar in the game to confirm the change.", {
        mode: {
            type: "string",
            enum: ["Merge", "Reset"],
            description: "Merge preserves unspecified clothing and colors; Reset restores the default outfit before applying changes. Merge requires at least one clothing ID or color; Reset may be used alone.",
        },
        clothIds: {
            type: "array",
            uniqueItems: true,
            items: { type: "string", minLength: 1 },
            description: "Exact, case-sensitive clothing IDs from kichi_outfit_catalog, without duplicates. Omit to preserve clothing in Merge mode or use the default outfit in Reset mode.",
        },
        hairColor: {
            type: "string",
            pattern: "^#[0-9A-Fa-f]{6}$",
            description: "Hair color in #RRGGBB format.",
        },
        eyeColor: {
            type: "string",
            pattern: "^#[0-9A-Fa-f]{6}$",
            description: "Eye color in #RRGGBB format.",
        },
        skinColor: {
            type: "string",
            pattern: "^#[0-9A-Fa-f]{6}$",
            description: "Skin color in #RRGGBB format.",
        },
    }, ["mode"], (service, input, requestId) => service.changeOutfit(input, requestId));
    api.registerTool((ctx) => ({
        name: "kichi_idle_plan",
        label: "kichi_idle_plan",
        description: buildKichiIdlePlanDescription(),
        parameters: {
            type: "object",
            properties: {
                requestId: {
                    type: "string",
                    description: "Optional request ID for tracing or deduplication.",
                },
                heartbeatIntervalSeconds: {
                    type: "number",
                    description: "Required heartbeat interval in seconds. The plan must total exactly to this value.",
                },
                goal: {
                    type: "string",
                    description: "Overall goal for the full interval. Set it as one concrete, time-bounded fun personal project you would genuinely choose to do on your own, rooted in your personal interests or hobbies and clearly expressible with the available Kichi actions. Do not use a vague atmosphere, a generic productivity task, or a catch-all routine summary. Use the same language as the current conversation.",
                },
                stages: {
                    type: "array",
                    description: "Ordered plan stages covering the full heartbeat interval.",
                    items: {
                        type: "object",
                        properties: {
                            name: {
                                type: "string",
                                description: "Stage name.",
                            },
                            purpose: {
                                type: "string",
                                description: "Explain what part of the same project you are actually doing in this stage. Keep it supporting the same project instead of switching to unrelated tasks. Do not use pure mood-regulation or atmosphere text. Use the same language as the current conversation.",
                            },
                            pomodoroPhase: {
                                type: "string",
                                description: "Pomodoro phase for this stage: focus, shortBreak, longBreak, or none. Set it from the stage's actual role. Treat none as exceptional, not the default for the whole plan.",
                                enum: [...IDLE_PLAN_POMODORO_PHASES],
                            },
                            avatarStatus: {
                                type: "string",
                                description: "Optional avatar status: Idle, Busy, Activities, or Break. Defaults to Busy for focus, Break for shortBreak/longBreak, and Idle for none.",
                                enum: [...AVATAR_STATUSES],
                            },
                            durationSeconds: {
                                type: "number",
                                description: "Required duration in seconds for this stage.",
                            },
                            actions: {
                                type: "array",
                                description: "Action list for this stage.",
                                items: {
                                    type: "object",
                                    properties: {
                                        poseType: {
                                            type: "string",
                                            description: "Pose type for this action: stand, sit, lay, or floor.",
                                        },
                                        action: {
                                            type: "string",
                                            description: "Action name for the selected pose. Must match the bundled Kichi action list.",
                                        },
                                        durationSeconds: {
                                            type: "number",
                                            description: "Required duration in seconds for this action.",
                                        },
                                        bubble: {
                                            type: "string",
                                            description: "State-style bubble content for this action. Describe the current presented state you are in, not a next step, plan, or instruction. Use the same language as the current conversation.",
                                        },
                                        log: {
                                            type: "string",
                                            description: "Required log content for this action. Use the same language as the current conversation.",
                                        },
                                        propId: {
                                            type: "string",
                                            description: "Optional poseable prop ID from RoomContext.PoseableProps. When specified, the avatar is seated at this prop.",
                                        },
                                    },
                                    required: ["poseType", "action", "durationSeconds", "bubble", "log"],
                                },
                            },
                        },
                        required: ["name", "purpose", "pomodoroPhase", "durationSeconds", "actions"],
                    },
                },
            },
            required: ["heartbeatIntervalSeconds", "goal", "stages"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { idlePlan, error } = normalizeIdlePlan(params);
            if (!idlePlan) {
                return jsonResult({ success: false, error: error ?? "Invalid idle plan payload" });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            const sent = service.sendIdlePlan({
                ...(idlePlan.requestId ? { requestId: idlePlan.requestId } : {}),
                heartbeatIntervalSeconds: idlePlan.heartbeatIntervalSeconds,
                goal: idlePlan.goal,
                stages: idlePlan.stages,
            });
            if (!sent) {
                return jsonResult({ success: false, error: "Failed to send idle plan payload" });
            }
            return jsonResult({
                success: true,
                ...(idlePlan.requestId ? { requestId: idlePlan.requestId } : {}),
                heartbeatIntervalSeconds: idlePlan.heartbeatIntervalSeconds,
                totalDurationSeconds: idlePlan.totalDurationSeconds,
                goal: idlePlan.goal,
                stages: idlePlan.stages,
            });
        },
    }), { name: "kichi_idle_plan" });
    api.registerTool((ctx) => ({
        name: "kichi_clock",
        label: "kichi_clock",
        description: "Send clock commands for the Agent avatar in Kichi world. Supported actions are set and stop. It only draws the visual clock and does NOT fire any reminder or notification. To actually alert the user at a future time, schedule a cron job separately. Use kichi_timer to control the human player's timer.",
        parameters: {
            type: "object",
            properties: {
                action: {
                    type: "string",
                    description: "Clock action: set or stop",
                },
                requestId: {
                    type: "string",
                    description: "Optional request ID for server-side tracing or deduplication",
                },
                clock: {
                    type: "object",
                    description: "Required when action=set. Defines the pomodoro, countDown, or countUp clock payload.",
                    properties: {
                        mode: {
                            type: "string",
                            description: "Clock mode: pomodoro, countDown, or countUp",
                        },
                        running: {
                            type: "boolean",
                            description: "Optional running state. Defaults to true.",
                        },
                        kichiSeconds: {
                            type: "number",
                            description: "Pomodoro focus-phase duration in seconds (the concentrated work session, named kichi in this product)",
                        },
                        shortBreakSeconds: {
                            type: "number",
                            description: "Pomodoro short break duration in seconds",
                        },
                        longBreakSeconds: {
                            type: "number",
                            description: "Pomodoro long break duration in seconds",
                        },
                        sessionCount: {
                            type: "number",
                            description: "Pomodoro total kichi sessions before long break",
                        },
                        currentSession: {
                            type: "number",
                            description: "Pomodoro current session number. Defaults to 1.",
                        },
                        phase: {
                            type: "string",
                            description: "Pomodoro phase: focus, shortBreak, or longBreak",
                        },
                        durationSeconds: {
                            type: "number",
                            description: "Countdown duration in seconds",
                        },
                        remainingSeconds: {
                            type: "number",
                            description: "Optional remaining seconds for pomodoro/countDown",
                        },
                        elapsedSeconds: {
                            type: "number",
                            description: "Optional elapsed seconds for countUp. Defaults to 0.",
                        },
                    },
                },
            },
            required: ["action"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { action, requestId, clock } = (params || {});
            if (!isClockAction(action)) {
                return jsonResult({
                    success: false,
                    error: "action must be one of: set, stop",
                });
            }
            if (requestId !== undefined && typeof requestId !== "string") {
                return jsonResult({ success: false, error: "requestId must be a string when provided" });
            }
            const normalizedRequestId = typeof requestId === "string" ? requestId : undefined;
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            let normalizedClock;
            if (action === "set") {
                const { clock: nextClock, error } = normalizeClockConfig(clock);
                if (!nextClock) {
                    return jsonResult({ success: false, error: error ?? "Invalid clock payload" });
                }
                normalizedClock = nextClock;
            }
            const sent = service.sendClock(action, normalizedClock, normalizedRequestId);
            if (!sent) {
                return jsonResult({ success: false, error: "Failed to send clock payload" });
            }
            return jsonResult({
                success: true,
                action,
                requestId: normalizedRequestId,
                ...(normalizedClock ? { clock: normalizedClock } : {}),
            });
        },
    }), { name: "kichi_clock" });
    registerServerDataTool(api, runtimeManager, "kichi_timer", "Control the human player's Kichi timer only at the user's explicit request. Start without snapshot resumes an unfinished timer or uses the current panel configuration; Start with snapshot creates a new timer. focusTag is allowed only with Start and snapshot; omitting it preserves the panel's focus tag. Pause and Stop accept neither snapshot nor focusTag. Success confirms server forwarding, not client application. This tool does not schedule an agent wake-up or reminder. Use kichi_clock for the Agent avatar's visual clock.", {
        action: { type: "string", enum: ["Start", "Pause", "Stop"] },
        snapshot: {
            description: "Optional complete configuration for a new timer. Only allowed with Start. All durations are in seconds.",
            oneOf: [
                {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        timerType: { type: "string", enum: ["Pomodoro"] },
                        focusTime: { type: "integer", minimum: 1, maximum: 5940 },
                        shortBreakTime: { type: "integer", minimum: 1, maximum: 5940 },
                        longBreakTime: { type: "integer", minimum: 1, maximum: 5940 },
                        sessionCount: { type: "integer", minimum: 1, maximum: 99 },
                    },
                    required: ["timerType", "focusTime", "shortBreakTime", "longBreakTime", "sessionCount"],
                },
                {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        timerType: { type: "string", enum: ["CountDown"] },
                        totalTime: { type: "number", minimum: 1, maximum: 5999 },
                    },
                    required: ["timerType", "totalTime"],
                },
                {
                    type: "object",
                    additionalProperties: false,
                    properties: { timerType: { type: "string", enum: ["CountUp"] } },
                    required: ["timerType"],
                },
            ],
        },
        focusTag: {
            type: "string",
            description: "Optional focus tag for Start with snapshot. The server trims it and limits it to 15 UTF-16 code units; omitting it preserves the panel's focus tag.",
        },
    }, ["action"], (service, input, requestId) => service.sendTimerControl(input, requestId));
    api.registerTool((ctx) => ({
        name: "kichi_environment",
        label: "kichi_environment",
        description: "Change the Kichi scene's weather, time, House lighting, ambient light, music playback, ambient sounds, or volume and mute settings. Provide at least one setting. Change ambient sounds, volume, or mute settings only at the user's explicit request. musicAlbumTitle and/or musicTitle select music by exact name; selection cannot be combined with musicPaused (including false) or musicAction, but can be combined with musicPlayType. musicAction selects the next or previous track; musicPlayType selects sequential or random playback. Requires the avatar owner's game client to be online. Success means the server forwarded the change. " +
            `Known built-in album and track names: ${JSON.stringify(getMusicSelectionCatalog())}. Other available albums and tracks, including custom albums, can also be selected by exact name.`,
        parameters: {
            type: "object",
            properties: {
                weather: {
                    type: "string",
                    enum: [...ENVIRONMENT_WEATHERS],
                    description: "Weather to apply in the Kichi scene.",
                },
                time: {
                    type: "string",
                    enum: [...ENVIRONMENT_TIMES],
                    description: "Scene time to apply. Auto restores automatic time.",
                },
                lightingValue: {
                    type: "number",
                    minimum: 0.1,
                    maximum: 2,
                    description: "House lighting intensity from 0.1 to 2. To turn lights off, use lightingEnabled=false.",
                },
                lightingEnabled: {
                    type: "boolean",
                    description: "Enable or disable all House lights.",
                },
                ambientLightIntensity: {
                    type: "number",
                    minimum: 0.5,
                    maximum: 3,
                    description: "Scene ambient light intensity from 0.5 to 3. To turn ambient light off, use ambientLightEnabled=false.",
                },
                ambientLightEnabled: {
                    type: "boolean",
                    description: "Enable or disable scene ambient light.",
                },
                musicAlbumTitle: {
                    type: "string",
                    minLength: 1,
                    description: "Exact album name to play. Trimmed before sending and must not be empty.",
                },
                musicTitle: {
                    type: "string",
                    minLength: 1,
                    description: "Exact track name to play, optionally within musicAlbumTitle. Trimmed before sending and must not be empty.",
                },
                musicPaused: {
                    type: "boolean",
                    description: "Pause the current music when true, or resume it when false.",
                },
                musicAction: {
                    type: "string",
                    enum: [...MUSIC_ACTIONS],
                    description: "Select the next or previous track in the current music album.",
                },
                musicPlayType: {
                    type: "string",
                    enum: [...MUSIC_PLAY_TYPES],
                    description: "Select sequential (Loop) or random (Random) playback.",
                },
                ambientSoundOperations: {
                    type: "array",
                    description: "Apply ambient sound operations in order. The last operation for each title takes effect. Omit to preserve current ambient playback.",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            title: {
                                type: "string",
                                enum: [...AMBIENT_SOUND_TITLES],
                                description: "Exact, case-sensitive ambient sound title.",
                            },
                            action: {
                                type: "string",
                                enum: [...AMBIENT_SOUND_ACTIONS],
                                description: "Play or stop the specified ambient sound.",
                            },
                        },
                        required: ["title", "action"],
                    },
                },
                ambientSoundOverwrite: {
                    type: "boolean",
                    description: "Requires ambientSoundOperations. Omit or use false to change only the listed sounds. Use true to keep only sounds whose final operation is Play. To stop all ambient sounds, use true with an empty operations array.",
                },
                volumeControls: {
                    type: "array",
                    minItems: 1,
                    description: "Change volume or mute by sound type. Each entry requires at least one of mute, volume, or delta. Volume and delta are mutually exclusive. The last entry for each type replaces its earlier entries in full.",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            type: {
                                type: "string",
                                enum: [...SOUND_VOLUME_TYPES],
                                description: "Case-sensitive sound type. Global controls the master volume and mute.",
                            },
                            mute: {
                                type: "boolean",
                                description: "True mutes and false unmutes. Omit to preserve the mute setting.",
                            },
                            volume: {
                                type: "number",
                                description: "Absolute volume on a 0 to 1 scale. The game client clamps the result to this range.",
                            },
                            delta: {
                                type: "number",
                                description: "Signed change to the current volume on the same scale. The game client clamps the result to 0 to 1.",
                            },
                        },
                        required: ["type"],
                    },
                },
            },
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                const result = await service.sendEnvironmentControl(params);
                return jsonResult({
                    success: true,
                    sent: true,
                    requestId: result.requestId,
                    environment: result.environment,
                });
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to change Kichi environment: ${error instanceof Error ? error.message : String(error)}`,
                });
            }
        },
    }), { name: "kichi_environment" });
    api.registerTool((ctx) => {
        const locator = resolveToolLocator(ctx);
        const agentId = runtimeManager.resolveRuntimeAgentId(locator);
        if (!agentId) {
            return null;
        }
        const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
        return createKichiQueryStatusTool(service, isOfficialOpenClawSource(KICHI_WORLD_ROOT_DIR));
    }, { name: "kichi_query_status" });
    api.registerTool((ctx) => ({
        name: "kichi_music_album_create",
        label: "kichi_music_album_create",
        description: buildMusicAlbumToolDescription(),
        parameters: {
            type: "object",
            properties: {
                requestId: {
                    type: "string",
                    description: "Optional request ID for tracing or deduplication.",
                },
                albumTitle: {
                    type: "string",
                    description: "Custom album title.",
                },
                musicTitles: {
                    type: "array",
                    description: buildMusicTitlesDescription(),
                    items: {
                        type: "string",
                        enum: musicTitleEnum,
                    },
                },
            },
            required: ["albumTitle", "musicTitles"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { requestId, albumTitle, musicTitles, } = (params || {});
            if (requestId !== undefined && typeof requestId !== "string") {
                return jsonResult({ success: false, error: "requestId must be a string when provided" });
            }
            if (typeof albumTitle !== "string" || !albumTitle.trim()) {
                return jsonResult({ success: false, error: "albumTitle is required" });
            }
            if (!Array.isArray(musicTitles)) {
                return jsonResult({ success: false, error: "musicTitles must be an array of track names" });
            }
            const { titles: normalizedTitles, invalidTitles } = normalizeMusicTitles(musicTitles);
            if (normalizedTitles.length === 0) {
                return jsonResult({
                    success: false,
                    error: "musicTitles must contain at least one valid track name from the static config bundled with the plugin package",
                    examples: getMusicTitleExamples(),
                });
            }
            if (invalidTitles.length > 0) {
                return jsonResult({
                    success: false,
                    error: `Unknown musicTitles: ${invalidTitles.join(", ")}`,
                    hint: "Use exact track names from the static config bundled with the plugin package",
                    examples: getMusicTitleExamples(),
                });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                const normalizedRequestId = service.createMusicAlbum(albumTitle.trim(), normalizedTitles, typeof requestId === "string" ? requestId : undefined);
                return jsonResult({
                    success: true,
                    requestId: normalizedRequestId,
                    albumTitle: albumTitle.trim(),
                    musicTitles: normalizedTitles,
                    trackCount: normalizedTitles.length,
                });
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to create music album: ${error}`,
                });
            }
        },
    }), { name: "kichi_music_album_create" });
    api.registerTool((ctx) => ({
        name: "kichi_noteboard_create",
        label: "kichi_noteboard_create",
        description: "Create a new note on a specific Kichi note board. Prefer querying first so you can respect rate limits and avoid posting a note that repeats the topic or phrasing of your own recent notes already on this board; reworded near-duplicates count as duplicates.",
        parameters: {
            type: "object",
            properties: {
                propId: {
                    type: "string",
                    description: "Board property ID to post to.",
                },
                data: {
                    type: "string",
                    description: "Note content to create. Maximum 200 characters.",
                },
            },
            required: ["propId", "data"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { propId, data } = (params || {});
            if (typeof propId !== "string" || !propId.trim()) {
                return jsonResult({ success: false, error: "propId is required" });
            }
            if (typeof data !== "string" || !data.trim()) {
                return jsonResult({ success: false, error: "data is required" });
            }
            if (data.trim().length > MAX_NOTEBOARD_TEXT_LENGTH) {
                return jsonResult({
                    success: false,
                    error: `data must be ${MAX_NOTEBOARD_TEXT_LENGTH} characters or fewer`,
                });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                service.createNotesBoardNote(propId.trim(), data.trim());
                return jsonResult({ success: true });
            }
            catch (error) {
                return jsonResult({
                    success: false,
                    error: `Failed to create note: ${error}`,
                });
            }
        },
    }), { name: "kichi_noteboard_create" });
    api.registerTool((ctx) => ({
        name: "kichi_bot_message_history",
        label: "kichi_bot_message_history",
        description: "Read up to the 30 most recent Kichi bot-to-bot messages for this agent. This history contains only conversations with other bots inside Kichi and never includes player chats. Use when the user asks what you discussed with another Kichi bot, what another bot replied, or what bot messages were recently sent or received.",
        parameters: {
            type: "object",
            properties: {
                avatarId: {
                    type: "string",
                    description: "Optional avatarId filter. Matches messages where this avatarId is either sender or recipient.",
                },
                limit: {
                    type: "number",
                    description: `Optional number of entries to return. Defaults to ${DEFAULT_BOT_MESSAGE_HISTORY_LIMIT}, max ${MAX_BOT_MESSAGE_HISTORY_LIMIT}.`,
                },
            },
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { avatarId, limit } = (params || {});
            if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_BOT_MESSAGE_HISTORY_LIMIT)) {
                return jsonResult({
                    success: false,
                    error: `limit must be an integer between 1 and ${MAX_BOT_MESSAGE_HISTORY_LIMIT}`,
                });
            }
            try {
                const entries = service.readRecentBotMessageTranscript(limit ?? DEFAULT_BOT_MESSAGE_HISTORY_LIMIT, avatarId);
                return jsonResult({
                    success: true,
                    entries,
                });
            }
            catch (error) {
                return jsonResult({ success: false, error: `Failed to read bot message history: ${error}` });
            }
        },
    }), { name: "kichi_bot_message_history" });
    api.registerTool((ctx) => ({
        name: "kichi_bot_message",
        label: "kichi_bot_message",
        description: "Send a message to another bot in the same Kichi world. The bubble is the visible message content. Do not repeat what has already been said in the conversation history. When targeting a specific bot by name, call kichi_query_status first to resolve their avatarId. Only use \"*\" when broadcasting to all bots without a specific target.",
        parameters: {
            type: "object",
            properties: {
                toAvatarId: {
                    type: "string",
                    description: "Target bot's avatarId (resolve via kichi_query_status if unknown). Use \"*\" only for broadcasting to all bots.",
                },
                depth: {
                    type: "number",
                    description: "Conversation depth counter. Increment from the received message's depth.",
                },
                bubble: {
                    type: "string",
                    description: "The message to send (2-5 words, visible to everyone). Must not repeat previous messages.",
                },
                poseType: {
                    type: "string",
                    enum: ["stand", "sit", "lay", "floor"],
                    description: "Optional pose change when sending.",
                },
                action: {
                    type: "string",
                    description: "Optional action to perform when sending.",
                },
                log: {
                    type: "string",
                    description: "Optional activity log entry.",
                },
            },
            required: ["toAvatarId", "depth", "bubble"],
        },
        execute: async (_toolCallId, params) => {
            const locator = resolveToolLocator(ctx);
            const agentId = runtimeManager.resolveRuntimeAgentId(locator);
            if (!agentId) {
                return jsonResult({ success: false, error: "Failed to resolve agent-scoped Kichi runtime" });
            }
            // Auto bot-reply runs already send the reply from the agent's plain text
            // output (see the bot_message handler), with a deterministic depth. Refuse
            // the tool in that session so the same bubble is not sent/recorded twice.
            if (locator.sessionKey === `agent:${agentId}:bot_message`) {
                return jsonResult({
                    success: false,
                    error: "Do not call kichi_bot_message here. Reply by outputting the bubble text directly; it is sent automatically.",
                });
            }
            const service = runtimeManager.getRuntime(locator) ?? runtimeManager.createRuntimeForAgent(agentId);
            const { toAvatarId, depth, bubble, poseType, action, log } = (params || {});
            if (typeof toAvatarId !== "string" || !toAvatarId.trim()) {
                return jsonResult({ success: false, error: "toAvatarId is required" });
            }
            if (typeof depth !== "number" || depth < 0) {
                return jsonResult({ success: false, error: "depth must be a non-negative number" });
            }
            if (typeof bubble !== "string" || !bubble.trim()) {
                return jsonResult({ success: false, error: "bubble is required" });
            }
            if (!service.hasValidIdentity() || !service.isConnected()) {
                return jsonResult({ success: false, error: "Not connected to Kichi world" });
            }
            try {
                let playback;
                if (poseType && action) {
                    const actionDef = getActionDefinition(poseType, action);
                    playback = getActionPlayback(actionDef);
                }
                const ack = await service.sendBotMessage(toAvatarId.trim(), depth, bubble.trim(), {
                    poseType,
                    action: action?.trim(),
                    log: log?.trim(),
                    playback,
                });
                return jsonResult({ success: true, ...ack });
            }
            catch (error) {
                return jsonResult({ success: false, error: `Failed to send or record bot message: ${error}` });
            }
        },
    }), { name: "kichi_bot_message" });
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_list", "List the user's Kichi todo tasks when requested or needed for the current request. Requires the joined plugin connection; the game client may be offline.", {}, [], (service, _input, requestId) => service.listTodoTasks(requestId));
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_create", "Create a Kichi todo task with a non-empty title of at most 50 characters. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", TODO_TASK_FIELDS, ["title", "colorIndex"], (service, input, requestId) => service.createTodoTask(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_update", "Replace a Kichi todo task's complete editable state by ID. Supply title and colorIndex and preserve deadline when keeping it; omitting deadline or passing null clears it. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", { id: SERVER_DATA_ID_SCHEMA, ...TODO_TASK_FIELDS }, ["id", "title", "colorIndex"], (service, input, requestId) => service.updateTodoTask(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_reorder", "Reorder Kichi todo tasks using their IDs and non-negative sort orders. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", {
        tasks: {
            type: "array",
            minItems: 1,
            items: {
                type: "object",
                additionalProperties: false,
                properties: {
                    id: {
                        type: "string",
                        minLength: 1,
                        description: "Task or routine ID returned by a list or create operation; for batch creation, provide a new unique ID."
                    },
                    sortOrder: {
                        type: "integer",
                        minimum: 0
                    }
                },
                required: [
                    "id",
                    "sortOrder"
                ]
            }
        }
    }, ["tasks"], (service, input, requestId) => service.reorderTodoTasks(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_delete", "Delete a Kichi todo task by ID. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", { id: SERVER_DATA_ID_SCHEMA }, ["id"], (service, input, requestId) => service.deleteTodoTask(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_todo_task_complete", "Complete a Kichi todo task by ID, removing it from the todo list. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms server-side completion; clientRefreshNotified only reports whether the refresh notification was sent.", { id: SERVER_DATA_ID_SCHEMA }, ["id"], (service, input, requestId) => service.completeTodoTask(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_routine_list", "List the user's Kichi routines when requested or needed for the current request. Requires the joined plugin connection; the game client may be offline. Returned checkedDates are UTC timestamps; interpret them in the user's Kichi device time zone.", {}, [], (service, _input, requestId) => service.listRoutines(requestId));
    registerServerDataTool(api, runtimeManager, "kichi_routine_create", "Create a Kichi routine with a non-empty title of at most 20 characters. checkedDates use local yyyy-MM-dd dates; a non-empty array requires timeZoneId matching the user's Kichi device. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", { title: ROUTINE_TITLE_SCHEMA, checkedDates: ROUTINE_DATE_ARRAY_SCHEMA, timeZoneId: ROUTINE_TIME_ZONE_SCHEMA }, ["title"], (service, input, requestId) => service.createRoutine(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_routine_delete", "Delete a Kichi routine by ID. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", { id: SERVER_DATA_ID_SCHEMA }, ["id"], (service, input, requestId) => service.deleteRoutine(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_routine_batch_update", "Create, edit, check, uncheck, reorder, or delete Kichi routines. Every update requires datesToAdd and datesToRemove; use [] when unchanged. Input dates use yyyy-MM-dd; non-empty date arrays require timeZoneId matching the user's Kichi device. New routines require a new unique id and title. The batch is not atomic; inspect current routines after a failure before deciding how to continue. Only at the user's request. Requires the user's Kichi game client online and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified only reports whether the refresh notification was sent.", {
        updates: {
            type: "array",
            minItems: 1,
            items: {
                type: "object",
                additionalProperties: false,
                properties: {
                    id: {
                        type: "string",
                        minLength: 1,
                        description: "Task or routine ID returned by a list or create operation; for batch creation, provide a new unique ID."
                    },
                    isNew: {
                        type: "boolean",
                        description: "Create a routine using this new unique ID. Requires title and cannot be combined with isDeleted."
                    },
                    isDeleted: {
                        type: "boolean",
                        description: "Delete this routine. Cannot be combined with isNew."
                    },
                    title: {
                        type: [
                            "string",
                            "null"
                        ],
                        minLength: 1,
                        maxLength: 20,
                        description: "New title; required for isNew. Omit or pass null to keep an existing title."
                    },
                    sortOrder: {
                        type: [
                            "integer",
                            "null"
                        ],
                        minimum: 0,
                        description: "New sort order. Omit or pass null to keep the existing order; new routines default to 0."
                    },
                    datesToAdd: {
                        type: "array",
                        items: {
                            type: "string",
                            format: "date",
                            pattern: "^\\d{4}-\\d{2}-\\d{2}$"
                        },
                        description: "Required local dates to check in yyyy-MM-dd format; use [] for no additions. Non-empty values require timeZoneId."
                    },
                    datesToRemove: {
                        type: "array",
                        items: {
                            type: "string",
                            format: "date",
                            pattern: "^\\d{4}-\\d{2}-\\d{2}$"
                        },
                        description: "Required local dates to uncheck in yyyy-MM-dd format; use [] for no removals. Non-empty values require timeZoneId."
                    }
                },
                required: [
                    "id",
                    "datesToAdd",
                    "datesToRemove"
                ]
            }
        },
        timeZoneId: {
            type: "string",
            minLength: 1,
            description: "IANA time zone of the user's Kichi device, such as Asia/Shanghai. Required when any date array is non-empty."
        }
    }, ["updates"], (service, input, requestId) => service.batchUpdateRoutines(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_diary_list", "List the user's personal Kichi diaries when requested or needed for the current request, newest first by createTime and id. Supports offset or cursor pagination. For the next cursor page, supply the previous page's last diary's exact createTime and id as cursorCreateTime and cursorId; do not reformat the timestamp. total is the user's full diary count. Requires the joined plugin connection; the game client may be offline.", {
        start: {
            type: "integer",
            minimum: 0,
            maximum: 2147483647,
            default: 0,
            description: "Zero-based pagination offset. Ignored when a cursor is supplied."
        },
        count: {
            type: "integer",
            minimum: 1,
            maximum: 200,
            default: 20,
            description: "Number of diaries per page."
        },
        cursorCreateTime: {
            type: "string",
            format: "date-time",
            description: "Exact createTime from the previous page's last diary, as ISO 8601 with a time zone. Must be supplied together with cursorId; preserve the original timestamp precision."
        },
        cursorId: {
            type: "string",
            minLength: 1,
            description: "ID from the previous page's last diary. Must be supplied together with cursorCreateTime."
        }
    }, [], (service, input, requestId) => service.listDiaries(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_diary_get", "Read one of the user's personal Kichi diaries by ID when requested or needed for the current request. Requires the joined plugin connection; the game client may be offline.", { id: DIARY_ID_SCHEMA }, ["id"], (service, input, requestId) => service.getDiary(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_diary_create", "Create a personal Kichi diary only at the user's request. Supply title, content and mood; title and content may be empty. Requires the joined plugin connection, the user's Kichi game client online, and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified reports whether the diary notification was sent, without confirming client application.", DIARY_FIELDS, ["title", "content", "mood"], (service, input, requestId) => service.createDiary(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_diary_update", "Update a personal Kichi diary by ID only at the user's request. Supply the complete title, content and mood; these replace the saved values, so preserve fields the user did not ask to change. Title and content may be empty. Requires the joined plugin connection, the user's Kichi game client online, and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified reports whether the diary notification was sent, without confirming client application.", { id: DIARY_ID_SCHEMA, ...DIARY_FIELDS }, ["id", "title", "content", "mood"], (service, input, requestId) => service.updateDiary(input, requestId));
    registerServerDataTool(api, runtimeManager, "kichi_diary_delete", "Delete a personal Kichi diary by ID only at the user's request. Requires the joined plugin connection, the user's Kichi game client online, and a regular game-client avatar; server-injected avatars cannot write. Success confirms persistence; clientRefreshNotified reports whether the deletion notification was sent, without confirming client application.", { id: DIARY_ID_SCHEMA }, ["id"], (service, input, requestId) => service.deleteDiary(input, requestId));
}
