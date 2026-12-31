use super::{err, Connection, OptionalExtension, SqliteRepository, TransactionBehavior};
use crate::{
    adapters::media::MediaStore,
    application::{
        dto::MapNoteTagReference,
        map_tools::{self, LibraryMapTools, MapToolsData, SaveMapToolsInput, VersionedMapTools, MAX_MAP_BYTES, MAX_REVISION},
        AppError,
    },
    domain::model::{Recipe, Tag},
};
use rusqlite::params;
use std::collections::{BTreeMap, HashSet};

fn initialize(conn: &Connection) -> Result<(), AppError> {
    // Legacy recipe writes can rewrite the maps table. Map and tag identity
    // are checked against the current snapshot inside the same transaction.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS map_tools (
            map_id TEXT PRIMARY KEY NOT NULL,
            revision INTEGER NOT NULL CHECK(revision > 0),
            payload TEXT NOT NULL
        );",
    ).map_err(err)
}

fn exists(conn: &Connection) -> Result<bool, AppError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='map_tools')",
        [],
        |row| row.get(0),
    ).map_err(err)
}

fn known_map(conn: &Connection, map_id: &str) -> Result<(), AppError> {
    let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM maps WHERE id=?1)", [map_id], |row| row.get(0)).map_err(err)?;
    if !present {
        return Err(AppError::new("NOT_FOUND", "Map not found"));
    }
    Ok(())
}

fn decode(revision: i64, payload: String) -> Result<VersionedMapTools, AppError> {
    if !(1..=MAX_REVISION as i64).contains(&revision) || payload.len() > MAX_MAP_BYTES {
        return Err(err("Invalid map tools size or revision"));
    }
    let data: MapToolsData = serde_json::from_str(&payload).map_err(err)?;
    data.validate()?;
    Ok(VersionedMapTools { revision: revision as u64, data })
}

fn encode(data: &MapToolsData) -> Result<String, AppError> {
    let mut payload = Vec::new();
    data.write_payload(&mut payload)?;
    String::from_utf8(payload).map_err(err)
}

fn load_one(conn: &Connection, map_id: &str) -> Result<VersionedMapTools, AppError> {
    if !exists(conn)? {
        return Ok(VersionedMapTools::default());
    }
    let row = conn.query_row(
        "SELECT revision, payload FROM map_tools WHERE map_id=?1",
        [map_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(err)?;
    row.map(|(rev, data)| decode(rev, data)).transpose().map(Option::unwrap_or_default)
}

pub(super) fn load_all(conn: &Connection) -> Result<LibraryMapTools, AppError> {
    if !exists(conn)? {
        return Ok(LibraryMapTools::new());
    }
    let mut query = conn.prepare("SELECT map_id, revision, payload FROM map_tools").map_err(err)?;
    let rows = query.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?))
    }).map_err(err)?;
    rows.map(|row| {
        let (id, revision, data) = row.map_err(err)?;
        Ok((id, decode(revision, data)?))
    }).collect()
}

fn upsert(conn: &Connection, map_id: &str, revision: u64, payload: &str) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO map_tools (map_id, revision, payload) VALUES (?1, ?2, ?3)
         ON CONFLICT(map_id) DO UPDATE SET revision=excluded.revision, payload=excluded.payload",
        params![map_id, revision as i64, payload],
    ).map_err(err)?;
    Ok(())
}

/// Notes and canvas layers carrying `tag_id`, by map and id.
pub(super) fn tag_references(conn: &Connection, tag_id: &str) -> Result<Vec<MapNoteTagReference>, AppError> {
    if !exists(conn)? {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for (map_id, state) in load_all(conn)? {
        let mut ids: Vec<_> = state.data.tag_holders().filter(|(_, tags)| tags.iter().any(|id| id == tag_id)).map(|(id, _)| id.clone()).collect();
        ids.sort();
        out.extend(ids.into_iter().map(|note_id| MapNoteTagReference { map_id: map_id.clone(), note_id }));
    }
    Ok(out)
}

/// Drops note and canvas references to lineups that were deleted or moved to another map,
/// in the transaction that removed them.
pub(super) fn prune_lineup_references(conn: &Connection, recipes: &[Recipe]) -> Result<(), AppError> {
    if !exists(conn)? {
        return Ok(());
    }
    let recipe_maps: BTreeMap<&str, &str> = recipes.iter().map(|recipe| (recipe.id.as_str(), recipe.map_id.as_str())).collect();
    for (map_id, mut state) in load_all(conn)? {
        if !state.data.retain_recipe_refs(|id| recipe_maps.get(id) == Some(&map_id.as_str())) {
            continue;
        }
        if state.revision >= MAX_REVISION {
            return Err(AppError::new("CONFLICT", "Map tools revision limit reached"));
        }
        upsert(conn, &map_id, state.revision + 1, &encode(&state.data)?)?;
    }
    Ok(())
}

pub(super) fn prune_deleted_entities(conn: &Connection, removed_maps: bool, removed_tags: bool, tags: &[Tag]) -> Result<(), AppError> {
    if !exists(conn)? {
        return Ok(());
    }
    if removed_maps {
        conn.execute("DELETE FROM map_tools WHERE map_id NOT IN (SELECT id FROM maps)", []).map_err(err)?;
    }
    if !removed_tags {
        return Ok(());
    }
    let tags: HashSet<_> = tags.iter().map(|tag| tag.id.as_str()).collect();
    for (map_id, mut state) in load_all(conn)? {
        if !state.data.retain_tags(|id| tags.contains(id)) {
            continue;
        }
        if state.revision >= MAX_REVISION {
            return Err(AppError::new("CONFLICT", "Map tools revision limit reached"));
        }
        upsert(conn, &map_id, state.revision + 1, &encode(&state.data)?)?;
    }
    Ok(())
}

impl SqliteRepository {
    pub(crate) fn map_tools(&self, map_id: &str) -> Result<VersionedMapTools, AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        known_map(&tx, map_id)?;
        let state = load_one(&tx, map_id)?;
        tx.commit().map_err(err)?;
        Ok(state)
    }

    pub(crate) fn save_map_tools(&self, input: SaveMapToolsInput, media: &MediaStore) -> Result<VersionedMapTools, AppError> {
        input.data.validate()?;
        if input.expected_revision >= MAX_REVISION {
            return Err(AppError::new("CONFLICT", "Map tools revision limit reached"));
        }
        let payload = encode(&input.data)?;
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        known_map(&tx, &input.map_id)?;
        let current = load_one(&tx, &input.map_id)?;
        if current.revision != input.expected_revision {
            return Err(AppError::new("CONFLICT", "Map tools have changed"));
        }
        let tag_ids: HashSet<&str> = input.data.tag_holders().flat_map(|(_, tags)| tags.iter().map(String::as_str)).collect();
        let mut known_tag = tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM tags WHERE id=?1)").map_err(err)?;
        for id in tag_ids {
            if !known_tag.query_row([id], |row| row.get::<_, bool>(0)).map_err(err)? {
                return Err(AppError::new("NOT_FOUND", "Map note tag not found"));
            }
        }
        drop(known_tag);
        let recipe_ids: HashSet<&str> = input.data.recipe_refs().map(String::as_str).collect();
        let mut known_recipe = tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM recipes WHERE id=?1 AND map_id=?2)").map_err(err)?;
        for id in recipe_ids {
            if !known_recipe.query_row(params![id, input.map_id], |row| row.get::<_, bool>(0)).map_err(err)? {
                return Err(AppError::new("NOT_FOUND", "Referenced lineup not found on this map"));
            }
        }
        drop(known_recipe);
        let existing: BTreeMap<_, _> = current.data.media_refs().map(|reference| (&reference.hash, reference)).collect();
        let mut refs = BTreeMap::new();
        map_tools::add_media_refs(&mut refs, input.data.media_refs())?;
        for reference in refs.values() {
            if existing.get(&reference.hash).copied() != Some(reference) {
                media.read(reference)?;
            }
        }
        initialize(&tx)?;
        let revision = current.revision + 1;
        upsert(&tx, &input.map_id, revision, &payload)?;
        tx.commit().map_err(err)?;
        Ok(VersionedMapTools { revision, data: input.data })
    }

    pub(crate) fn load_all_map_tools(&self) -> Result<LibraryMapTools, AppError> {
        let conn = self.conn.lock().map_err(err)?;
        load_all(&conn)
    }

    pub(crate) fn load_backup_state(&self) -> Result<(
        crate::application::ports::VersionedSnapshot,
        crate::application::preferences::VersionedPreferences,
        LibraryMapTools,
    ), AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        let state = super::load_conn(&tx)?;
        let preferences = super::load_preferences_conn(&tx)?;
        let tools = load_all(&tx)?;
        map_tools::validate_library(&state.snapshot, &tools)?;
        tx.commit().map_err(err)?;
        Ok((state, preferences, tools))
    }

    /// Persist a validated import into its unpublished destination.
    pub(crate) fn restore_initial_map_tools(&self, tools: &LibraryMapTools) -> Result<(), AppError> {
        if self.lease.is_none() {
            return Err(err("Map tools restore requires a protected library"));
        }
        if tools.is_empty() {
            return Ok(());
        }
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        initialize(&tx)?;
        if !load_all(&tx)?.is_empty() {
            return Err(err("Map tools restore requires an empty destination"));
        }
        let snapshot = super::load_conn(&tx)?.snapshot;
        map_tools::validate_library(&snapshot, tools)?;
        for (map_id, state) in tools {
            upsert(&tx, map_id, state.revision, &encode(&state.data)?)?;
        }
        tx.commit().map_err(err)
    }
}
