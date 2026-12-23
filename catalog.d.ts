export const DEFAULT_BASE_URL: string;
export const CACHE_TTL_MS: number;
export type CatalogModel = {
  id: string; name: string; reasoning: boolean; api?: "openai-completions"; baseUrl?: string; input: ("text" | "image")[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number; maxTokens: number; thinkingLevelMap?: Record<string, string>;
};
export type DecisionCatalogModel = {
  id: string; name: string; input: ("text" | "image")[];
  cost: { input: number };
  contextWindow: number;
};
export type ImageCatalogModel = {
  id: string; name: string;
  /** USD per million tokens. imageOutput is per-token (pi-ai semantics), omitted when Requesty reports no output_image price. */
  cost: { input: number; output: number; imageOutput?: number };
};
export type CatalogOptions = { apiKey: string; signal?: AbortSignal; baseUrl?: string; fetch?: typeof fetch; now?: () => number; ttlMs?: number; timeoutMs?: number; allowAtIds?: boolean };
export type Catalog<Model> = {
  get(options?: { force?: boolean }): Promise<{ models: Model[]; source: "network" | "cache" | "stale"; warning?: string }>;
  clear(): void;
};
export function createCatalog(options: CatalogOptions & { includeManaged?: boolean }): Catalog<CatalogModel>;
export function createImageCatalog(options: CatalogOptions): Catalog<ImageCatalogModel>;
export function createDecisionCatalog(options: CatalogOptions): Catalog<DecisionCatalogModel>;
export function compatibleId(id: unknown, options?: { allowAtIds?: boolean }): id is string;
export function isDecisionOnlyId(id: string): boolean;
export function chatOutputLimit(id: string, maxTokens: number): number;
export function isBlockedGeminiChatId(id: string): boolean;
export function projectModels(rows: unknown[], options?: { allowAtIds?: boolean; baseUrl?: string }): CatalogModel[];
export function projectImageModels(rows: unknown[], options?: { allowAtIds?: boolean; baseUrl?: string }): ImageCatalogModel[];
