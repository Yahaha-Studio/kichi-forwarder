import type { ActionPlayback, ActionResult, AvatarStatus, BotMessageHistoryEntry, BotMessageReceivedPayload, BotMessageTranscriptEntry, ClockAction, ClockConfig, DiaryCreateAckPayload, DiaryCreateInput, DiaryDeleteAckPayload, DiaryDeleteInput, DiaryGetAckPayload, DiaryGetInput, DiaryListAckPayload, DiaryListInput, DiaryUpdateAckPayload, DiaryUpdateInput, EnvironmentControlAckPayload, EmojiAckPayload, GlanceAckPayload, GlanceTarget, HookNotifyType, IdlePlanContent, KichiConnectionStatus, KichiEnvironment, KichiLogger, MateDailySchedule, OutfitCatalogAckPayload, OutfitControlAckPayload, OutfitQueryAckPayload, PoseType, QueryStatusResultPayload, RoutineBatchUpdateAckPayload, RoutineBatchUpdateInput, RoutineCreateAckPayload, RoutineCreateInput, RoutineDeleteAckPayload, RoutineDeleteInput, RoutineListAckPayload, StatusAckPayload, TimerControl, TimerControlAckPayload, TodoTaskCompleteAckPayload, TodoTaskCompleteInput, TodoTaskCreateAckPayload, TodoTaskCreateInput, TodoTaskDeleteAckPayload, TodoTaskDeleteInput, TodoTaskListAckPayload, TodoTaskReorderAckPayload, TodoTaskReorderInput, TodoTaskUpdateAckPayload, TodoTaskUpdateInput } from "./types.js";
type AckFailureResult = {
    success: false;
    error: string;
    errorCode?: string;
    errorMessage?: string;
};
export type JoinResult = {
    success: true;
} | AckFailureResult;
export type LeaveResult = {
    success: true;
} | AckFailureResult;
export type KichiForwarderServiceOptions = {
    agentId: string;
    runtimeDir: string;
    resolveEnvironmentHost: (environment: KichiEnvironment) => string | null;
};
export type BotMessageReceivedHandler = (service: KichiForwarderService, msg: BotMessageReceivedPayload) => void;
export declare class KichiForwarderService {
    private logger;
    private options;
    private ws;
    private stopped;
    private reconnectTimeout;
    private joinTimeout;
    private identity;
    private host;
    private environment;
    private joinResolve;
    private pendingRequests;
    onBotMessageReceived: BotMessageReceivedHandler | null;
    private cachedRoomContext;
    constructor(logger: KichiLogger, options: KichiForwarderServiceOptions);
    start(): void;
    stop(): void;
    switchHost(host: string, environment?: KichiEnvironment): Promise<KichiConnectionStatus>;
    join(avatarId: string, botName: string, bio: string, tags: string[], source: string): Promise<JoinResult>;
    sendAction(status: ActionResult): void;
    sendStatus(poseType: PoseType | "", action: string, bubble: string, log: string, playback: ActionPlayback, avatarStatus: AvatarStatus, propId?: string): void;
    sendStatusVerified(poseType: PoseType | "", action: string, bubble: string, log: string, playback: ActionPlayback, avatarStatus: AvatarStatus, propId?: string): Promise<StatusAckPayload>;
    sendHookNotify(hookType: HookNotifyType, bubble: string): void;
    recordSmsLastMessageReceivedAt(): void;
    sendIdlePlan(payload: IdlePlanContent): boolean;
    syncMateDailySchedule(schedule: MateDailySchedule): void;
    sendClock(action: ClockAction, clock?: ClockConfig, requestId?: string): boolean;
    sendGlance(target: GlanceTarget, durationSeconds?: number, requestId?: string): Promise<GlanceAckPayload>;
    sendEnvironmentControl(control: unknown, requestId?: string): Promise<Extract<EnvironmentControlAckPayload, {
        success: true;
    }>>;
    sendEmoji(emojiName: unknown, requestId?: string): Promise<Extract<EmojiAckPayload, {
        success: true;
    }>>;
    getOutfitCatalog(requestId?: string): Promise<Extract<OutfitCatalogAckPayload, {
        success: true;
    }>>;
    queryOutfit(requestId?: string): Promise<Extract<OutfitQueryAckPayload, {
        success: true;
    }>>;
    changeOutfit(control: unknown, requestId?: string): Promise<Extract<OutfitControlAckPayload, {
        success: true;
    }>>;
    queryStatus(requestId?: string): Promise<QueryStatusResultPayload>;
    sendTimerControl(timer: TimerControl, requestId?: string): Promise<Extract<TimerControlAckPayload, {
        success: true;
    }>>;
    listTodoTasks(requestId?: string): Promise<TodoTaskListAckPayload>;
    createTodoTask(input: TodoTaskCreateInput, requestId?: string): Promise<TodoTaskCreateAckPayload>;
    updateTodoTask(input: TodoTaskUpdateInput, requestId?: string): Promise<TodoTaskUpdateAckPayload>;
    reorderTodoTasks(input: TodoTaskReorderInput, requestId?: string): Promise<TodoTaskReorderAckPayload>;
    deleteTodoTask(input: TodoTaskDeleteInput, requestId?: string): Promise<TodoTaskDeleteAckPayload>;
    completeTodoTask(input: TodoTaskCompleteInput, requestId?: string): Promise<TodoTaskCompleteAckPayload>;
    listRoutines(requestId?: string): Promise<RoutineListAckPayload>;
    createRoutine(input: RoutineCreateInput, requestId?: string): Promise<RoutineCreateAckPayload>;
    deleteRoutine(input: RoutineDeleteInput, requestId?: string): Promise<RoutineDeleteAckPayload>;
    batchUpdateRoutines(input: RoutineBatchUpdateInput, requestId?: string): Promise<RoutineBatchUpdateAckPayload>;
    listDiaries(input?: DiaryListInput, requestId?: string): Promise<DiaryListAckPayload>;
    getDiary(input: DiaryGetInput, requestId?: string): Promise<DiaryGetAckPayload>;
    createDiary(input: DiaryCreateInput, requestId?: string): Promise<DiaryCreateAckPayload>;
    updateDiary(input: DiaryUpdateInput, requestId?: string): Promise<DiaryUpdateAckPayload>;
    deleteDiary(input: DiaryDeleteInput, requestId?: string): Promise<DiaryDeleteAckPayload>;
    createNotesBoardNote(propId: string, data: string): void;
    createMusicAlbum(albumTitle: string, musicTitles: string[], requestId?: string): string;
    sendBotMessage(toAvatarId: string, depth: number, bubble: string, options?: {
        poseType?: PoseType;
        action?: string;
        log?: string;
        playback?: ActionPlayback;
        history?: BotMessageHistoryEntry[];
    }): Promise<Record<string, unknown>>;
    isConnected(): boolean;
    getCachedRoomContext(): Record<string, unknown> | null;
    hasValidIdentity(): boolean;
    isLlmRuntimeEnabled(): boolean;
    getCurrentHost(): string;
    getAgentId(): string;
    getRuntimeDir(): string;
    getStatePath(): string;
    getBotMessageHistoryPath(): string;
    readRecentBotMessageTranscript(limit?: number, avatarId?: string): BotMessageTranscriptEntry[];
    getIdentityPath(): string;
    readSavedAvatarId(): string | null;
    requestRejoin(): {
        accepted: boolean;
        mode: "sent" | "waiting_open" | "reconnecting" | "unavailable";
        message: string;
    };
    getConnectionStatus(): KichiConnectionStatus;
    leave(): Promise<LeaveResult>;
    private connect;
    private handleMessage;
    private buildAckFailure;
    private tryResolvePendingRequest;
    private rejectPendingRequests;
    private sendServerDataRequest;
    private requireIdentity;
    private sendRequest;
    private loadIdentity;
    private saveIdentity;
    private clearAuthKey;
    private sendRejoinPayload;
    private getWebsocketState;
    private getIdentityDir;
    private getSmsStatePath;
    private getWsUrl;
    private persistCurrentHost;
    private updateSmsLastActiveAt;
    private updateSmsState;
    private appendBotMessageTranscript;
    private quarantineCorruptFile;
    private readJsonFileOrQuarantine;
    private readStateFile;
    private readSmsStateFile;
    private readBotMessageTranscriptStore;
    private isValidBotMessageTranscriptEntry;
    private clearReconnectTimeout;
    private clearJoinTimeout;
    private scheduleReconnect;
    private closeSocket;
    private failPendingJoin;
    private logPrefix;
    private log;
}
export {};
