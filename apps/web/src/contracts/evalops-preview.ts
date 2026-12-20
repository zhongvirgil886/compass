import type { Definition } from "./evalops-policy";
export type FrozenSet = {
  requiresV4?: Partition[];
  setId: string;
  version: number;
  name: string;
  method: string;
  profile?: string;
  methodVersion: number;
  validation: number;
  test: number;
};
export type PublishedStandard = {
  standardId: string;
  version: number;
  definition: Definition;
};
export type PreviewOptions = {
  sets: FrozenSet[];
  standards: PublishedStandard[];
  unavailable: number;
  unscoped?: number;
};
export type Partition = "validation" | "test";
export type BindingPreview = PublishedStandard & {
  digests: Record<string, string>;
  binding?: {
    setId: string;
    setVersion: number;
    setDigest: string;
    method: string;
    profile?: string;
    methodVersion: number;
    expectedSchemaVersion: number;
    expectedVersions?: number[];
    observations?: string[];
    judge?: string;
    blockers?: string[];
    partition: Partition;
    count: number;
    repeat: number;
    trials: number;
  };
};
