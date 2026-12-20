import type { Definition } from "./evalops-policy";
import type { Rating } from "./evalops-scoring";

export type StandardRef = {
  standardId: string;
  version: number;
  revision: number;
};

export type StandardVersion = StandardRef & {
  baseVersion: number | null;
  definition: Definition;
  status: "draft" | "published";
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  publishedAt: string | null;
  retiredBy: string | null;
  retiredAt: string | null;
  retirementReason: string | null;
};

export type StandardResponse = { versions: StandardVersion[] };

export type StandardQuery = {
  standardId?: string;
  version?: number;
  q?: string;
  method?: string;
  status?: "draft" | "published" | "retired";
  grader?: string;
  baseline?: string;
};

type Target = { standardId: string; version: number; expectedRevision: number };
export type StandardCommand = { requestId: string } & (
  | { action: "create"; definition: Definition }
  | { action: "derive"; standardId: string; baseVersion: number }
  | ({ action: "save"; definition: Definition } & Target)
  | ({ action: "publish"; ratingsByTrial?: Record<string, Record<string, Rating>> } & Target)
  | ({ action: "retire"; reason: string } & Target)
);
