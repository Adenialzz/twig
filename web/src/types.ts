export type Route = Partial<Record<'page'|'q'|'topic'|'collection'|'type'|'sort'|'doc'|'path'|'view'|'anchor'|'list'|'node'|'mode'|'thread'|'context'|'annotation'|'summary'|'saved', string>>;
export interface WikiDocument {
  doc_id: string;
  doc_type: 'user_note'|'external_resource'|'article';
  resource_type?: 'paper'|'article'|'docs'|'product'|'git_repo';
  title: string;
  topics: string[];
  source: string;
  ingested_at: string;
  updated_at?: string | null;
  related_to: string[];
  collections?: string[];
}
export interface Topic {slug: string; description: string}
export interface Snapshot {path: string; fetched_at?: string; version?: string; note?: string; translation?: {path: string; stale: boolean}}
export interface LibraryData {
  library_id?:string;
  default_library?:boolean;
  requires_login?: boolean;
  root: string;
  documents: WikiDocument[];
  topics: Topic[];
  cards: Record<string, string>;
  summaries: Record<string, string>;
  snapshots: Record<string, Snapshot>;
}
export interface DocumentView extends WikiDocument {summary: string}
export interface TopicView extends Topic {name: string; count: number}
export interface Library extends LibraryData {
  documents: DocumentView[];
  topics: TopicView[];
  collections: {name: string; count: number}[];
  pathRoutes: Map<string, Route>;
}
export interface CheckResult {ok: boolean; output: string; exit_code?: number}
export type Runtime='codex'|'dsh'|'agy';
export interface QueuedMessage {id:string;text:string}
export interface Session {
  pinned?:boolean; unread?:boolean;
  archived?: boolean;
  runtime?: Runtime;
  workspace?: string;
  id: string; title: string; model?: string; effort?: string; service_tier?: string|null;
  state: 'running'|'waiting'|'verifying'|'completed'|'interrupted'|'failed';
  turn_id?: string; error?: string; checks?: CheckResult;
  diff?: string; workspace_changes?: string; updated_at: number;
}
export interface FileChange {path: string; diff?: string}
export type ThreadItem =
  | {id: string; type: 'userMessage'; content: {type: string; text?: string}[]}
  | {id: string; type: 'agentMessage'|'plan'; text: string}
  | {id: string; type: 'reasoning'}
  | {id: string; type: 'commandExecution'; command: string; status: string; aggregatedOutput?: string; exitCode?: number}
  | {id: string; type: 'fileChange'; changes: FileChange[]; status: string}
  | {id: string; type: 'mcpToolCall'; server: string; tool: string; status: string; result?: unknown; error?: unknown}
  | {id: string; type: 'webSearch'; query?: string; action?: {query?: string}; status?: string}
  | {id: string; type: 'imageView'|'contextCompaction'};
export interface Turn {id: string; status: string; items: ThreadItem[]}
export interface Thread {id: string; turns: Turn[]}
export interface Question {
  id: string; question: string; isSecret?: boolean;
  options?: {label: string; description?: string}[];
}
interface RequestParams {threadId: string; turnId?: string; itemId?: string}
export type AgentRequest = {id: number|string} & (
  | {method: 'item/tool/requestUserInput'; params: RequestParams & {questions: Question[]}}
  | {method: 'item/commandExecution/requestApproval'|'item/fileChange/requestApproval'|'item/permissions/requestApproval'; params: RequestParams & {
    reason?: string; command?: string; cwd?: string; grantRoot?: string;
    permissions?: unknown; availableDecisions?: (string|Record<string, unknown>)[];
  }}
  | {method: 'mcpServer/elicitation/request'; params: RequestParams & {message: string; url?: string; requestedSchema?: unknown}}
);
export interface RateLimitWindow {usedPercent: number; windowDurationMins?: number|null; resetsAt?: number|null}
export interface RateLimitSnapshot {
  limitName?: string|null; primary?: RateLimitWindow|null; secondary?: RateLimitWindow|null;
}
export interface AgentState {
  stream_id?: string;
  queue?:QueuedMessage[]; dispatching?:boolean;
  model_versions?: Partial<Record<Runtime,number>>;
  workspaces?: string[];
  rate_limits?: Record<string,RateLimitSnapshot>; rate_limits_error?: string|null;
  revision: number; connected: boolean; connection_error?: string;
  cli_defaults?:Partial<Record<Runtime,{model:string;effort?:string}>>;
  model?: string; effort?: string; service_tier?: string|null; active: string[]; installed?: Runtime[];
  sessions: Session[]; thread?: Thread; requests: AgentRequest[];
}
export interface Skill {name: string; description: string; path: string}
export interface ModelOption {selected?:boolean; efforts?:string[]; default_effort?:string; model: string; name: string; fast_tier: string|null; fast_description?: string|null}
export interface PendingMessage {text: string; previousTurns: string[]; status: 'sending'|'accepted'|'failed'; error?: string}
export interface FileOpenTarget {round?:number; path: string; line?: number; endLine?: number; diff?: string; preferDiff?: boolean}
export interface WorkspaceDirEntry {name: string; path: string; kind: 'dir'|'file'; size?: number; media?: 'image'|'markdown'|'text'}
export interface WorkspaceFileData {
  path: string; name: string; kind: 'code'|'markdown'|'image'|'binary'|'too_large';
  language?: string; mime?: string; size: number; limit?: number; mtime?: number; content?: string;
}
export interface ReviewNote {anchor:string;text:string}
export interface Draft {reviews?:ReviewNote[];effort?:string; runtime?: Runtime;workspace?: string; pending?: PendingMessage; text: string; skills?: Skill[]; model?: string; fast?: boolean}
