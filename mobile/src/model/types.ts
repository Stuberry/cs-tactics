// P0-T9 view-model shapes. UI vocabulary only: lineup / point / group (rule 6).
import type { Kind } from '../../src-tauri/bindings/Kind';
import type { Side } from '../../src-tauri/bindings/Side';
import type { Status } from '../../src-tauri/bindings/Status';
import type { MediaRef } from '../../src-tauri/bindings/MediaRef';
import type { Coordinate } from '../../src-tauri/bindings/Coordinate';
import type { GroupKind } from '../../src-tauri/bindings/GroupKind';
import type { TagDimension } from '../../src-tauri/bindings/TagDimension';
import type { VideoRef } from '../../src-tauri/bindings/VideoRef';

export type { MediaRef };

export interface PointRef { readonly id: string; readonly name: string }

/** `aimReference` is the separate legacy `Aim.image` entry (rule 3); it follows the aim attachments. */
export type ImagePurpose = 'stand' | 'aim' | 'aimReference' | 'detail' | 'timing' | 'effect' | 'extra' | (string & {});

export interface ImageVM {
  readonly purpose: ImagePurpose;
  readonly media: MediaRef;
  readonly label: string | null;
  /** Where the image lives, so editors touch the right record. */
  readonly owner: 'lineup' | 'standPoint' | 'aimImage';
}

export interface LineupVM {
  readonly id: string;
  readonly mapId: string;
  readonly title: string;
  readonly kind: Kind;
  readonly side: Side;
  readonly status: Status;
  readonly updatedAt: number;
  readonly stand: PointRef | null;
  readonly land: PointRef | null;
  readonly techniqueIds: readonly string[];
  readonly techniqueNames: readonly string[];
  /** All resolvable tag ids (every dimension, technique included). */
  readonly tagIds: readonly string[];
  readonly areaNames: readonly string[];
  readonly natureNames: readonly string[];
  readonly customNames: readonly string[];
  readonly effects: readonly string[];
  readonly images: readonly ImageVM[];
  readonly moveImage: MediaRef | null;
  readonly standImage: MediaRef | null;
  readonly thumb: MediaRef | null;
  readonly groupIds: readonly string[];
  readonly aimText: string | null;
  /** Step text ("怎么扔"), raw; split by features/lineup/logic. */
  readonly steps: string | null;
  readonly techniqueDetail: string | null;
  readonly notes: string | null;
  readonly source: string | null;
  readonly aimCoordinate: Coordinate | null;
  readonly video: VideoRef | null;
  readonly searchText: string;
}

export interface PointVM {
  readonly id: string;
  readonly name: string;
  readonly coordinate: Coordinate | null;
  readonly effect: string | null;
  readonly note: string | null;
  readonly standImage: MediaRef | null;
  readonly asStand: readonly string[];
  readonly asLand: readonly string[];
}

export type MemberTarget = { readonly type: 'lineup'; readonly id: string } | { readonly type: 'group'; readonly id: string };

export interface MemberVM {
  readonly target: MemberTarget;
  /** Position in the stored member array (F-12 occurrence paths use it); `members` itself is in display order. */
  readonly index: number;
  readonly order: number;
  readonly label: string | null;
  readonly note: string | null;
}

export interface GroupVM {
  readonly id: string;
  readonly kind: GroupKind;
  readonly name: string;
  readonly side: Side;
  readonly brief: string | null;
  readonly tagIds: readonly string[];
  readonly members: readonly MemberVM[];
  readonly lineupIdsDeep: readonly string[];
}

export interface TagVM {
  readonly id: string;
  readonly name: string;
  readonly dimension: TagDimension;
  readonly color: string | null;
  readonly order: number | null;
}

export interface WorkspaceModel {
  readonly mapId: string;
  readonly revision: number | null;
  readonly lineups: readonly LineupVM[];
  readonly points: readonly PointVM[];
  readonly groups: readonly GroupVM[];
  readonly tags: readonly TagVM[];
  readonly lineupById: ReadonlyMap<string, LineupVM>;
  readonly pointById: ReadonlyMap<string, PointVM>;
  readonly groupById: ReadonlyMap<string, GroupVM>;
  readonly tagById: ReadonlyMap<string, TagVM>;
}
