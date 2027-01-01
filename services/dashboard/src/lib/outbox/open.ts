/** What the Bandeja's pieces share to open a side panel and to follow a sent request. */
import type { Track } from './track.js';

export interface Opener {
  agent(id: string): void;
  office(id: string): void;
  project(id: string | null | undefined): void;
  /** A panel is open: the page's one-key shortcuts must not act under it. */
  busy(): boolean;
}
/** A request that just went to an office; `ref` is its issue, empty for a letter to the lead. */
export interface SentTo { id: string; office: string; flowId: string; title: string; ref: string }
/** What the operator had written on a draft whose decision did not go through: coming back to it finds it all there. */
export interface Unsaved { error: string; text: string; dirty: boolean; destId: string; rejecting: boolean; rejectNote: string; sendNote: string; handFlow: string; handProject: string }
/** The props of TrackSteps for one sent request. */
export interface Follow {
  track: Track | null;
  holder: { name: string; running: boolean; since: string } | null;
  step: string;
  onAgent: (() => void) | null;
  onAnswer: (() => void) | null;
}
