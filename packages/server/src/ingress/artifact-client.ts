import type {
  Artifact,
  ArtifactChange,
  ArtifactCreate,
  ArtifactNew,
  ArtifactId,
  ArtifactOpen,
  ArtifactOpened,
  ArtifactRefusal,
} from '@ovh/core/contracts';

/** An authenticated sender: who owns its retries, and the name its text carries. */
export interface ArtifactSender {
  principal: string;
  name: string;
  /** The agent whose token this is, as for messages. */
  backend?: string | undefined;
}

/** What an authenticated sender may do with shown texts of this working folder, by ID only. */
export interface ClientArtifacts {
  create(sender: ArtifactSender, input: ArtifactCreate): { id: ArtifactId; revision: number };
  /** Undefined for an unknown ID and for another working folder alike. */
  read(id: string): Artifact | undefined;
  /** One page of the text read from a file artifact, empty when there is none. */
  document(artifact: Artifact, offset: number): { text: string; nextOffset: number | null };
  /** A text of the user's own, in the conversation of the running call, else the selected one. */
  start(input: ArtifactNew): Artifact;
  /** Shows the text at a heading, passage or step. Undefined as for `read`. */
  open(id: string, at: ArtifactOpen): ArtifactOpened | undefined;
  /** Removes the text for good. False for an unknown ID and for another working folder alike. */
  remove(id: string, by?: 'user' | 'client'): boolean;
  /** `revision` is the one this change made, also when it is replayed. */
  change(
    sender: ArtifactSender,
    id: string,
    input: ArtifactChange,
  ): { artifact: Artifact; revision: number } | { refusal: ArtifactRefusal } | undefined;
}

export const artifactMissing = 'Artifact not found';
