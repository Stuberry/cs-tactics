import { invoke } from "@tauri-apps/api/core";
import type { LibraryState } from "../src-tauri/bindings/LibraryState";
import type { CreateMapInput } from "../src-tauri/bindings/CreateMapInput";
import type { CreateRecipeInput } from "../src-tauri/bindings/CreateRecipeInput";
import type { CloneRecipeInput } from "../src-tauri/bindings/CloneRecipeInput";
import type { EditRecipeInput } from "../src-tauri/bindings/EditRecipeInput";
import type { DeleteRecipeInput } from "../src-tauri/bindings/DeleteRecipeInput";
import type { EditRecipePreview } from "../src-tauri/bindings/EditRecipePreview";
import type { MutationResult } from "../src-tauri/bindings/MutationResult";
import type { MediaRef } from "../src-tauri/bindings/MediaRef";
export const libraryState = (
  mapId: string | null,
  selectedRecipeId: string | null,
) => invoke<LibraryState>("library_state", { mapId, selectedRecipeId });
export const createMap = (input: CreateMapInput) =>
  invoke<MutationResult>("create_map", { input });
export const createRecipe = (input: CreateRecipeInput) =>
  invoke<MutationResult>("create_recipe", { input });
export const cloneRecipe = (input: CloneRecipeInput) =>
  invoke<MutationResult>("clone_recipe", { input });
export const previewEditRecipe = (input: EditRecipeInput) =>
  invoke<EditRecipePreview>("preview_edit_recipe", { input });
export const editRecipe = (input: EditRecipeInput) =>
  invoke<MutationResult>("edit_recipe", { input });
export const deleteRecipe = (input: DeleteRecipeInput) =>
  invoke<MutationResult>("delete_recipe", { input });
export const importImage = (path: string) =>
  invoke<MediaRef>("import_image", { path });
export const readImage = (media: MediaRef) =>
  invoke<string>("read_image", { media });
export const exportBackup = (path: string) =>
  invoke<void>("export_backup", { path });
export const cancelBackup = () => invoke<boolean>("cancel_backup");

import type { RestoreLibraryInput } from "../src-tauri/bindings/RestoreLibraryInput";
import type { RestoreLibraryResult } from "../src-tauri/bindings/RestoreLibraryResult";
export const restoreToNewLibrary = (input: RestoreLibraryInput) =>
  invoke<RestoreLibraryResult>("restore_to_new_library", { input });

import type { CreateLocationInput } from "../src-tauri/bindings/CreateLocationInput";
import type { EditLocationInput } from "../src-tauri/bindings/EditLocationInput";
import type { EditLocationPreview } from "../src-tauri/bindings/EditLocationPreview";
import type { DeleteLocationUnreferencedInput } from "../src-tauri/bindings/DeleteLocationUnreferencedInput";
export const createLocation = (input: CreateLocationInput) => invoke<MutationResult>("create_location", { input });
export const previewEditLocation = (input: EditLocationInput) => invoke<EditLocationPreview>("preview_edit_location", { input });
export const editLocation = (input: EditLocationInput) => invoke<MutationResult>("edit_location", { input });
export const deleteLocationUnreferenced = (input: DeleteLocationUnreferencedInput) => invoke<MutationResult>("delete_location_unreferenced", { input });

import type { CreateGroupInput } from "../src-tauri/bindings/CreateGroupInput";
import type { EditGroupInput } from "../src-tauri/bindings/EditGroupInput";
import type { DeleteGroupInput } from "../src-tauri/bindings/DeleteGroupInput";
import type { GroupViewInput } from "../src-tauri/bindings/GroupViewInput";
import type { GroupView } from "../src-tauri/bindings/GroupView";
export const createGroup = (input: CreateGroupInput) => invoke<MutationResult>("create_group", { input });
export const editGroup = (input: EditGroupInput) => invoke<MutationResult>("edit_group", { input });
export const deleteGroup = (input: DeleteGroupInput) => invoke<MutationResult>("delete_group", { input });
export const groupView = (input: GroupViewInput) => invoke<GroupView>("group_view", { input });

import type { ImageImportResult } from "../src-tauri/bindings/ImageImportResult";
import type { ImageInput, ImageResult } from "./features/attachmentSession";
import { validateImageBatch } from "./features/attachmentSession";
const importError = (error: unknown): { code: string; message: string } => {
  if (typeof error === 'object' && error !== null && 'message' in error) return { code: 'code' in error ? String(error.code) : 'MEDIA', message: String(error.message) };
  return { code: 'MEDIA', message: String(error) };
};
const previewCache = new Map<string, string>();
export async function previewImage(media: MediaRef): Promise<string> {
  const key = JSON.stringify(media), cached = previewCache.get(key);
  if (cached) { previewCache.delete(key); previewCache.set(key, cached); return cached; }
  const result = await invoke<string>("preview_image", { media });
  previewCache.set(key, result);
  if (previewCache.size > 24) previewCache.delete(previewCache.keys().next().value!);
  return result;
}
let importingImages = false;
export async function importImages(items: ImageInput[]): Promise<ImageResult[]> {
  if (importingImages) throw new Error('另一批图片正在导入，请稍后重试。');
  importingImages = true;
  try { return await importImagesBatch(items); } finally { importingImages = false; }
}
async function importImagesBatch(items: ImageInput[]): Promise<ImageResult[]> {
  validateImageBatch(items);
  if (!items.length) return [];
  if (items.some(i => i.source.kind !== items[0].source.kind)) throw new Error('请选择同一种来源的图片。');
  if (items[0].source.kind === 'path') {
    const results = await invoke<ImageImportResult[]>("import_image_paths", { input: { items: items.map(i => {
      if (i.source.kind !== 'path') throw new Error('请选择同一种来源的图片。');
      return { clientId: i.clientId, path: i.source.path };
    }) } });
    return results.map(result => result.media && !result.error
      ? { clientId: result.clientId, media: result.media }
      : { clientId: result.clientId, error: result.error ?? { code: 'MEDIA', message: '导入未返回结果。' } });
  }
  const results: ImageResult[] = [];
  for (const item of items) {
    if (item.source.kind !== 'blob') throw new Error('请选择同一种来源的图片。');
    try { results.push({ clientId: item.clientId, media: await invoke<MediaRef>("import_image_bytes", await item.source.blob.arrayBuffer()) }); }
    catch (error) { results.push({ clientId: item.clientId, error: importError(error) }); }
  }
  return results;
}

import type { LibraryInfo } from '../src-tauri/bindings/LibraryInfo';
import type { PreviewCopyV1Input } from '../src-tauri/bindings/PreviewCopyV1Input';
import type { PreviewCopyV1Result } from '../src-tauri/bindings/PreviewCopyV1Result';
import type { CopyV1LibraryInput } from '../src-tauri/bindings/CopyV1LibraryInput';
import type { CopyV1LibraryResult } from '../src-tauri/bindings/CopyV1LibraryResult';
import type { CleanupPreview } from '../src-tauri/bindings/CleanupPreview';
import type { CleanupInput } from '../src-tauri/bindings/CleanupInput';
import type { CleanupResult } from '../src-tauri/bindings/CleanupResult';
import type { OpenLibraryInput } from '../src-tauri/bindings/OpenLibraryInput';
import type { OpenLibraryResult } from '../src-tauri/bindings/OpenLibraryResult';
export const libraryInfo = () => invoke<LibraryInfo>('library_info');
export const settingsCatalog = () => invoke<import('../src-tauri/bindings/SettingsCatalog').SettingsCatalog>('settings_catalog');
export const settingsPoints = (mapId: string) => invoke<import('../src-tauri/bindings/SettingsPoint').SettingsPoint[]>('settings_points', { mapId });
export const previewCopyV1 = (input: PreviewCopyV1Input) => invoke<PreviewCopyV1Result>('preview_copy_v1_library', { input });
export const copyV1 = (input: CopyV1LibraryInput) => invoke<CopyV1LibraryResult>('copy_v1_to_new_library', { input });
export const previewCleanup = () => invoke<CleanupPreview>('preview_media_cleanup');
export const confirmCleanup = (input: CleanupInput) => invoke<CleanupResult>('confirm_media_cleanup', { input });
export const openExistingLibrary = (input: OpenLibraryInput & { remember?: boolean }) => invoke<OpenLibraryResult>('open_existing_library', { input });

export const createTechniqueTag = (input: import('../src-tauri/bindings/CreateTechniqueTagInput').CreateTechniqueTagInput) => invoke<MutationResult>('create_technique_tag', { input });
export const renameTechniqueTag = (input: import('../src-tauri/bindings/RenameTechniqueTagInput').RenameTechniqueTagInput) => invoke<MutationResult>('rename_technique_tag', { input });

import type { WorkspaceFilter } from "../src-tauri/bindings/WorkspaceFilter";
import type { WorkspaceQueryResult } from "../src-tauri/bindings/WorkspaceQueryResult";
export const queryWorkspace = (filter: WorkspaceFilter) => invoke<WorkspaceQueryResult>("query_workspace", { filter });

import type { VersionedPreferences } from "../src-tauri/bindings/VersionedPreferences";
import type { SavePreferencesInput } from "../src-tauri/bindings/SavePreferencesInput";
export const libraryPreferences = () => invoke<VersionedPreferences>("library_preferences");
export const saveLibraryPreferences = (input: SavePreferencesInput) => invoke<VersionedPreferences>("save_library_preferences", { input });
import type { EditMapInput } from '../src-tauri/bindings/EditMapInput';
import type { EditMapPreview } from '../src-tauri/bindings/EditMapPreview';
export const previewEditMap = (input: EditMapInput) => invoke<EditMapPreview>('preview_edit_map', { input });
export const editMap = (input: EditMapInput) => invoke<MutationResult>('edit_map', { input });

export const createTag = (input: import('../src-tauri/bindings/CreateTagInput').CreateTagInput) => invoke<MutationResult>('create_tag', { input });
export const editTag = (input: import('../src-tauri/bindings/EditTagInput').EditTagInput) => invoke<MutationResult>('edit_tag', { input });

export const openRecipeVideo = (mapId: string, recipeId: string, expectedRevision: number) => invoke<void>('open_recipe_video', { mapId, recipeId, expectedRevision });
// Bindings are generated from the Rust contract during the centralized build.
export const previewLegacyV5 = (input: import('../src-tauri/bindings/PreviewInput').PreviewInput) => invoke<import('../src-tauri/bindings/PreviewResult').PreviewResult>('preview_legacy_v5', { input });

export const executeLegacyV5 = (input: import('../src-tauri/bindings/ExecuteLegacyInput').ExecuteLegacyInput) => invoke<import('../src-tauri/bindings/ExecuteLegacyResult').ExecuteLegacyResult>('execute_legacy_v5', { input });
export const legacySourceRecords = (input: import('../src-tauri/bindings/SourceRecordsInput').SourceRecordsInput) => invoke<import('../src-tauri/bindings/SourceRecordsResult').SourceRecordsResult>('legacy_source_records', { input });

export const legacySourceRecordValue = (input: import('../src-tauri/bindings/SourceRecordValueInput').SourceRecordValueInput) => invoke<import('../src-tauri/bindings/SourceRecordValueResult').SourceRecordValueResult>('legacy_source_record_value', { input });

import type { StartupStatus } from '../src-tauri/bindings/StartupStatus';
export const startupStatus = () => invoke<StartupStatus>('startup_status');
export const chooseStartupLibrary = (input: OpenLibraryInput & { remember?: boolean }) => invoke<OpenLibraryResult>('choose_startup_library', { input });
export const rememberCurrentLibrary = () => invoke<void>('remember_current_library');
export const forgetDefaultLibrary = () => invoke<void>('forget_default_library');
