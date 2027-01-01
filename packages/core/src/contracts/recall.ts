/** One passage of a conversation or of a shown text, as the word search returns it. */
export interface RecallSection {
  /** What the words are matched against. Never returned. */
  search: string;
  /** When its first words were said, or when a shown text was last written. */
  time: string;
  /** The passage as a reader sees it. */
  text: string;
  speakers: readonly ('user' | 'assistant')[];
  artifactId?: string;
  artifactTitle?: string;
  /** Set when another sender wrote the text, which makes it external content. */
  sender?: string;
}

export interface RecallQuery {
  /** Word stems that are matched at the start of a word, any of them. */
  words: readonly string[];
  /** Only these sources are searched. */
  sources: readonly string[];
  from?: string | undefined;
  /** Exclusive. */
  before?: string | undefined;
  limit: number;
  offset: number;
}

export interface RecallMatch {
  source: string;
  section: Omit<RecallSection, 'search'>;
}

/** A word index in memory. A source is one conversation with its shown texts. */
export interface RecallIndex {
  /** The version of what is indexed for a source. */
  version(source: string): string | undefined;
  replace(source: string, version: string, sections: readonly RecallSection[]): void;
  /** Drops every source that is not named. */
  retain(sources: ReadonlySet<string>): void;
  find(query: RecallQuery): { total: number; matches: RecallMatch[] };
}
