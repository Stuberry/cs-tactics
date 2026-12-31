// P0-T6: one method per backend command; DTOs come only from src-tauri/bindings (G-16).
import type { LibraryState } from '../../src-tauri/bindings/LibraryState';
import type { UpdateCheck } from '../../src-tauri/bindings/UpdateCheck';
import type { UpdateProgress } from '../../src-tauri/bindings/UpdateProgress';
import type { CreateMapInput } from '../../src-tauri/bindings/CreateMapInput';
import type { CreateRecipeInput } from '../../src-tauri/bindings/CreateRecipeInput';
import type { CreateRecipesInput } from '../../src-tauri/bindings/CreateRecipesInput';
import type { CloneRecipeInput } from '../../src-tauri/bindings/CloneRecipeInput';
import type { EditRecipeInput } from '../../src-tauri/bindings/EditRecipeInput';
import type { DeleteRecipeInput } from '../../src-tauri/bindings/DeleteRecipeInput';
import type { EditRecipePreview } from '../../src-tauri/bindings/EditRecipePreview';
import type { MutationResult } from '../../src-tauri/bindings/MutationResult';
import type { MediaRef } from '../../src-tauri/bindings/MediaRef';
import type { RestoreLibraryInput } from '../../src-tauri/bindings/RestoreLibraryInput';
import type { RestoreLibraryResult } from '../../src-tauri/bindings/RestoreLibraryResult';
import type { CreateLocationInput } from '../../src-tauri/bindings/CreateLocationInput';
import type { EditLocationInput } from '../../src-tauri/bindings/EditLocationInput';
import type { EditLocationPreview } from '../../src-tauri/bindings/EditLocationPreview';
import type { DeleteLocationUnreferencedInput } from '../../src-tauri/bindings/DeleteLocationUnreferencedInput';
import type { CreateGroupInput } from '../../src-tauri/bindings/CreateGroupInput';
import type { EditGroupInput } from '../../src-tauri/bindings/EditGroupInput';
import type { DeleteGroupInput } from '../../src-tauri/bindings/DeleteGroupInput';
import type { GroupViewInput } from '../../src-tauri/bindings/GroupViewInput';
import type { GroupView } from '../../src-tauri/bindings/GroupView';
import type { LibraryInfo } from '../../src-tauri/bindings/LibraryInfo';
import type { SettingsCatalog } from '../../src-tauri/bindings/SettingsCatalog';
import type { SettingsPoint } from '../../src-tauri/bindings/SettingsPoint';
import type { PreviewCopyV1Input } from '../../src-tauri/bindings/PreviewCopyV1Input';
import type { PreviewCopyV1Result } from '../../src-tauri/bindings/PreviewCopyV1Result';
import type { CopyV1LibraryInput } from '../../src-tauri/bindings/CopyV1LibraryInput';
import type { CopyV1LibraryResult } from '../../src-tauri/bindings/CopyV1LibraryResult';
import type { CleanupPreview } from '../../src-tauri/bindings/CleanupPreview';
import type { CleanupInput } from '../../src-tauri/bindings/CleanupInput';
import type { CleanupResult } from '../../src-tauri/bindings/CleanupResult';
import type { OpenLibraryInput } from '../../src-tauri/bindings/OpenLibraryInput';
import type { OpenLibraryResult } from '../../src-tauri/bindings/OpenLibraryResult';
import type { CreateStartupLibraryInput } from '../../src-tauri/bindings/CreateStartupLibraryInput';
import type { RestoreStartupLibraryInput } from '../../src-tauri/bindings/RestoreStartupLibraryInput';
import type { CreateTechniqueTagInput } from '../../src-tauri/bindings/CreateTechniqueTagInput';
import type { RenameTechniqueTagInput } from '../../src-tauri/bindings/RenameTechniqueTagInput';
import type { WorkspaceFilter } from '../../src-tauri/bindings/WorkspaceFilter';
import type { WorkspaceQueryResult } from '../../src-tauri/bindings/WorkspaceQueryResult';
import type { VersionedPreferences } from '../../src-tauri/bindings/VersionedPreferences';
import type { SavePreferencesInput } from '../../src-tauri/bindings/SavePreferencesInput';
import type { EditMapInput } from '../../src-tauri/bindings/EditMapInput';
import type { EditMapPreview } from '../../src-tauri/bindings/EditMapPreview';
import type { CreateTagInput } from '../../src-tauri/bindings/CreateTagInput';
import type { EditTagInput } from '../../src-tauri/bindings/EditTagInput';
import type { PreviewInput } from '../../src-tauri/bindings/PreviewInput';
import type { PreviewResult } from '../../src-tauri/bindings/PreviewResult';
import type { ExecuteLegacyInput } from '../../src-tauri/bindings/ExecuteLegacyInput';
import type { ExecuteLegacyResult } from '../../src-tauri/bindings/ExecuteLegacyResult';
import type { SourceRecordsInput } from '../../src-tauri/bindings/SourceRecordsInput';
import type { SourceRecordsResult } from '../../src-tauri/bindings/SourceRecordsResult';
import type { SourceRecordValueInput } from '../../src-tauri/bindings/SourceRecordValueInput';
import type { SourceRecordValueResult } from '../../src-tauri/bindings/SourceRecordValueResult';
import type { DeleteTagInput } from '../../src-tauri/bindings/DeleteTagInput';
import type { PreviewDeleteTagInput } from '../../src-tauri/bindings/PreviewDeleteTagInput';
import type { DeleteTagPreview } from '../../src-tauri/bindings/DeleteTagPreview';
import type { StartupStatus } from '../../src-tauri/bindings/StartupStatus';
import type { SaveMapToolsInput, VersionedMapTools } from './mapTools';
// Batch image import types are front-end shapes (client ids + blobs), not DTOs.
import type { ImageInput, ImageResult } from '../features/attachmentSession';

export interface Kernel {
  mapTools(mapId: string): Promise<VersionedMapTools>;
  saveMapTools(input: SaveMapToolsInput): Promise<VersionedMapTools>;
  openMapNoteVideo(mapId: string, noteId: string, expectedRevision: number): Promise<void>;
  libraryState(mapId: string | null, selectedRecipeId: string | null): Promise<LibraryState>;
  settingsCatalog(): Promise<SettingsCatalog>;
  settingsPoints(mapId: string): Promise<SettingsPoint[]>;
  createMap(input: CreateMapInput): Promise<MutationResult>;
  createRecipe(input: CreateRecipeInput): Promise<MutationResult>;
  createRecipes(input: CreateRecipesInput): Promise<MutationResult>;
  cloneRecipe(input: CloneRecipeInput): Promise<MutationResult>;
  previewEditRecipe(input: EditRecipeInput): Promise<EditRecipePreview>;
  editRecipe(input: EditRecipeInput): Promise<MutationResult>;
  deleteRecipe(input: DeleteRecipeInput): Promise<MutationResult>;
  importImage(path: string): Promise<MediaRef>;
  readImage(media: MediaRef): Promise<string>;
  exportBackup(path: string): Promise<void>;
  cancelBackup(): Promise<boolean>;
  restoreToNewLibrary(input: RestoreLibraryInput): Promise<RestoreLibraryResult>;
  createLocation(input: CreateLocationInput): Promise<MutationResult>;
  previewEditLocation(input: EditLocationInput): Promise<EditLocationPreview>;
  editLocation(input: EditLocationInput): Promise<MutationResult>;
  deleteLocationUnreferenced(input: DeleteLocationUnreferencedInput): Promise<MutationResult>;
  createGroup(input: CreateGroupInput): Promise<MutationResult>;
  editGroup(input: EditGroupInput): Promise<MutationResult>;
  deleteGroup(input: DeleteGroupInput): Promise<MutationResult>;
  groupView(input: GroupViewInput): Promise<GroupView>;
  previewImage(media: MediaRef): Promise<string>;
  importImages(items: ImageInput[]): Promise<ImageResult[]>;
  libraryInfo(): Promise<LibraryInfo>;
  previewCopyV1(input: PreviewCopyV1Input): Promise<PreviewCopyV1Result>;
  copyV1(input: CopyV1LibraryInput): Promise<CopyV1LibraryResult>;
  previewCleanup(): Promise<CleanupPreview>;
  confirmCleanup(input: CleanupInput): Promise<CleanupResult>;
  openExistingLibrary(input: OpenLibraryInput & { remember?: boolean }): Promise<OpenLibraryResult>;
  createTechniqueTag(input: CreateTechniqueTagInput): Promise<MutationResult>;
  renameTechniqueTag(input: RenameTechniqueTagInput): Promise<MutationResult>;
  queryWorkspace(filter: WorkspaceFilter): Promise<WorkspaceQueryResult>;
  libraryPreferences(): Promise<VersionedPreferences>;
  saveLibraryPreferences(input: SavePreferencesInput): Promise<VersionedPreferences>;
  previewEditMap(input: EditMapInput): Promise<EditMapPreview>;
  editMap(input: EditMapInput): Promise<MutationResult>;
  createTag(input: CreateTagInput): Promise<MutationResult>;
  editTag(input: EditTagInput): Promise<MutationResult>;
  previewDeleteTag(input: PreviewDeleteTagInput): Promise<DeleteTagPreview>;
  deleteTag(input: DeleteTagInput): Promise<MutationResult>;
  openRecipeVideo(mapId: string, recipeId: string, expectedRevision: number): Promise<void>;
  previewLegacyV5(input: PreviewInput): Promise<PreviewResult>;
  executeLegacyV5(input: ExecuteLegacyInput): Promise<ExecuteLegacyResult>;
  legacySourceRecords(input: SourceRecordsInput): Promise<SourceRecordsResult>;
  legacySourceRecordValue(input: SourceRecordValueInput): Promise<SourceRecordValueResult>;
  startupStatus(): Promise<StartupStatus>;
  chooseStartupLibrary(input: OpenLibraryInput & { remember?: boolean }): Promise<OpenLibraryResult>;
  /** H-3: create a library in an empty / new folder and ask the host to open it in a new process. Needs no open library. */
  createStartupLibrary(input: CreateStartupLibraryInput): Promise<OpenLibraryResult>;
  /** H-3: restore a backup into an empty / new folder and ask the host to open it. Needs no open library. */
  restoreStartupLibrary(input: RestoreStartupLibraryInput): Promise<RestoreLibraryResult>;
  rememberCurrentLibrary(): Promise<void>;
  forgetDefaultLibrary(): Promise<void>;
  /** Host file picker (P3-T6 / P3-T10). Resolves to absolute paths, [] when cancelled, or null when the host has no
   *  native picker (browser preview: the UI falls back to an <input type="file">). */
  chooseFiles(kind: 'image' | 'video' | 'backup', multiple: boolean): Promise<string[] | null>;
  /** Host folder picker (P6 library / startup pages). Resolves to an absolute path, '' when cancelled, or null without a native picker. */
  chooseFolder(): Promise<string | null>;
  /** Host save dialog for a new backup file. Absolute path, '' when cancelled, null without a native picker. */
  chooseSaveFile(defaultName: string): Promise<string | null>;
  /** H-1 `open_external_url`: opens an http(s) URL in the system browser (F-5 sample library link). */
  openExternalUrl(url: string): Promise<void>;
  /** 版本更新: ask the GitHub releases API whether a newer installer exists. */
  checkUpdate(token?: string): Promise<UpdateCheck>;
  /** 版本更新: snapshot the database, download + verify the installer, launch it; the app then exits.
   *  Fails with NOT_SUPPORTED outside Windows (the UI offers the releases page instead). */
  installUpdate(version: string, token?: string): Promise<void>;
  /** `update-progress` events during installUpdate. Returns an unsubscribe. */
  onUpdateProgress(cb: (progress: UpdateProgress) => void): () => void;
  /** P6-T1 关于: the application version. */
  appVersion(): Promise<string>;
  /** P3-T13 / P3-T11: the host window's close request. `handler` resolves true to let the window close.
   *  Returns an unsubscribe. Browser preview / fake kernel: no-op (`beforeunload` covers it). */
  onCloseRequested(handler: () => Promise<boolean>): () => void;
}
