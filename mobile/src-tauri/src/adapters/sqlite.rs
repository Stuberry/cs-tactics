use crate::{
    application::{
        library_settings::{SettingsCatalog, SettingsPoint},
        ports::{Repository, VersionedSnapshot},
        AppError,
    },
    domain::model::*,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{de::DeserializeOwned, Serialize};
use std::{collections::{HashMap, HashSet}, path::Path, sync::{Arc, Mutex}, time::Duration};
use super::library_lease::LibraryLease;

mod map_tools;

const APP_ID: i64 = 0x43533254;
const MAX_REV: u64 = 9_007_199_254_740_991;
fn err(e: impl std::fmt::Display) -> AppError {
    AppError::new("STORAGE", &e.to_string())
}
fn json<T: Serialize>(v: &T) -> Result<String, AppError> {
    serde_json::to_string(v).map_err(err)
}

pub struct SqliteRepository {
    conn: Mutex<Connection>,
    snapshot_cache: Mutex<Option<CachedSnapshot>>,
    media_dir: std::path::PathBuf,
    lease: Option<Arc<LibraryLease>>,
}
struct CachedSnapshot {
    data_version: i64,
    state: Arc<VersionedSnapshot>,
}

impl SqliteRepository {
    pub(crate) fn settings_catalog(&self) -> Result<SettingsCatalog, AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        let mut point_counts = std::collections::BTreeMap::new();
        let mut framed_point_counts = std::collections::BTreeMap::new();
        {
            let mut stmt = tx.prepare_cached(
                "SELECT map_id, COUNT(*), SUM(CASE WHEN
                    json_extract(payload, '$.coordinate') IS NOT NULL OR
                    json_extract(payload, '$.incompleteCoordinate') IS NOT NULL
                  THEN 1 ELSE 0 END)
                 FROM locations GROUP BY map_id",
            ).map_err(err)?;
            let mut rows = stmt.query([]).map_err(err)?;
            while let Some(row) = rows.next().map_err(err)? {
                let map_id: String = row.get(0).map_err(err)?;
                point_counts.insert(map_id.clone(), row.get(1).map_err(err)?);
                framed_point_counts.insert(map_id, row.get(2).map_err(err)?);
            }
        }
        let tag_usage = {
            let mut stmt = tx.prepare_cached(
                "SELECT tag_id, COUNT(*) FROM (
                    SELECT DISTINCT recipe_id, tag_id FROM recipe_tags
                    UNION ALL SELECT DISTINCT group_id, tag_id FROM group_tags
                    UNION ALL SELECT DISTINCT locations.id, value FROM locations,
                        json_each(locations.payload, '$.suggestedTechniqueTagIds')
                    WHERE type = 'text'
                 ) GROUP BY tag_id",
            ).map_err(err)?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
            rows.collect::<Result<_, _>>().map_err(err)?
        };
        let catalog = SettingsCatalog {
            revision: read_revision(&tx)?,
            maps: read_rows(&tx, "maps")?,
            tags: read_rows(&tx, "tags")?,
            point_counts,
            framed_point_counts,
            tag_usage,
        };
        tx.commit().map_err(err)?;
        Ok(catalog)
    }

    pub(crate) fn settings_points(&self, map_id: &str) -> Result<Vec<SettingsPoint>, AppError> {
        let conn = self.conn.lock().map_err(err)?;
        let mut stmt = conn.prepare_cached(
            "WITH refs AS (
                SELECT stand_id AS location_id, id FROM recipes WHERE map_id = ?1 AND stand_id IS NOT NULL
                UNION
                SELECT land_id, id FROM recipes WHERE map_id = ?1 AND land_id IS NOT NULL
             ), totals AS (
                SELECT location_id, COUNT(*) AS n FROM refs GROUP BY location_id
             )
             SELECT locations.id, json_extract(payload, '$.name'), COALESCE(totals.n, 0),
                    json_extract(payload, '$.coordinate') IS NOT NULL
             FROM locations LEFT JOIN totals ON location_id = locations.id
             WHERE map_id = ?1 ORDER BY position",
        ).map_err(err)?;
        let rows = stmt.query_map([map_id], |r| Ok(SettingsPoint {
            id: r.get(0)?,
            name: r.get(1)?,
            count: r.get(2)?,
            has_coord: r.get(3)?,
        })).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)
    }

    /// Load a v1 source without creating it or opening it for writes.
    pub(crate) fn read_v1_source(path: &Path) -> Result<(VersionedSnapshot, crate::application::map_tools::LibraryMapTools), AppError> {
        if !std::fs::symlink_metadata(path).map_err(err)?.file_type().is_file() {
            return Err(err("Source database is not a regular file"));
        }
        // SQLite may create shared-memory/recovery files when opening a WAL or
        // hot journal even read-only. Require a cleanly closed source instead.
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            match std::fs::symlink_metadata(std::path::Path::new(&sidecar)) {
                Ok(_) => return Err(err("Source SQLite has active or uncheckpointed sidecars; close source cleanly")),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
                Err(e) => return Err(err(e)),
            }
        }
        let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        let id: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0)).map_err(err)?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).map_err(err)?;
        if id != APP_ID || version != 1 { return Err(err("Unrecognized or unsupported database")); }
        let tx = conn.transaction().map_err(err)?;
        let snapshot = load_conn(&tx)?;
        let tools = map_tools::load_all(&tx)?;
        crate::application::map_tools::validate_library(&snapshot.snapshot, &tools)?;
        tx.commit().map_err(err)?;
        Ok((snapshot, tools))
    }
    /// Copy the live database into a new standalone file with `VACUUM INTO`.
    /// Runs outside any transaction, under the same lease guard and connection lock as writes.
    pub fn snapshot_to(&self, dest: &Path) -> Result<(), AppError> {
        if std::fs::symlink_metadata(dest).is_ok() { return Err(err("Snapshot destination already exists")); }
        let target = dest.to_str().ok_or_else(|| err("Snapshot path is not valid UTF-8"))?;
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let conn = self.conn.lock().map_err(err)?;
        conn.execute("VACUUM INTO ?1", [target]).map_err(err)?;
        Ok(())
    }
    pub fn restore_initial(&self, snapshot: &Snapshot, revision: u64) -> Result<(), AppError> {
        // The legacy two-step restore has no v2 resource transaction protocol.
        if self.lease.is_some() { return Err(err("Legacy restore is not available for protected libraries")); }
        if revision > MAX_REV {
            return Err(err("Invalid revision"));
        }
        self.commit(0, snapshot)?;
        let conn = self.conn.lock().map_err(err)?;
        conn.execute(
            "UPDATE metadata SET revision=?1 WHERE id=1",
            [revision as i64],
        )
        .map_err(err)?;
        Ok(())
    }
    /// Only for an unpublished, incomplete v2 destination held exclusively by
    /// the restore operation. The caller must validate and finalize the library.
    pub(crate) fn restore_protected_initial(&self, snapshot: &Snapshot, revision: u64) -> Result<(), AppError> {
        self.restore_streamed_snapshot(snapshot, revision, super::media::ImageValidation::Decode)
    }

    /// OnAccess is only used after the stream has verified every reference
    /// against the exact bytes written into the unpublished mobile library.
    pub(crate) fn restore_streamed_snapshot(&self, snapshot: &Snapshot, revision: u64, validation: super::media::ImageValidation) -> Result<(), AppError> {
        if self.lease.is_none() || revision > MAX_REV { return Err(err("Invalid protected restore")); }
        self.commit_checked(0, snapshot, validation, |_| Ok(()))?;
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let conn = self.conn.lock().map_err(err)?;
        conn.execute("UPDATE metadata SET revision=?1 WHERE id=1", [revision as i64]).map_err(err)?;
        Ok(())
    }
    pub(crate) fn restore_initial_preferences(&self, state: &crate::application::preferences::VersionedPreferences) -> Result<(), AppError> {
        if self.lease.is_none() || state.revision > MAX_REV { return Err(err("Invalid protected preferences restore")); }
        crate::application::preferences::validate(&state.preferences)?;
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        let conn = self.conn.lock().map_err(err)?;
        conn.execute("UPDATE library_preferences SET revision=?1,payload=?2 WHERE id=1", params![state.revision as i64, json(&state.preferences)?]).map_err(err)?; Ok(())
    }
    /// Called only while initializing an exclusively leased incomplete library.
    pub(crate) fn set_initial_archive_binding(&self, binding: Option<&str>) -> Result<(), AppError> {
        if self.lease.is_none() { return Err(err("Archive binding requires protected library")); }
        if let Some(s)=binding {if s.len()!=64 || !s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){return Err(err("Invalid archive binding"));}}
        let _guard=self.lease.as_ref().map(|lease|lease.enter()).transpose()?;
        let conn=self.conn.lock().map_err(err)?;
        conn.execute("UPDATE legacy_archive_binding SET digest=?1 WHERE id=1",[binding]).map_err(err)?;
        Ok(())
    }
    pub fn open(path: &Path) -> Result<Self, AppError> {
        Self::reject_protected_parent(path)?;
        Self::open_inner(path, true, 1, None)
    }

    /// Open an existing database without SQLite's CREATE flag.
    pub fn open_existing(path: &Path) -> Result<Self, AppError> {
        Self::reject_protected_parent(path)?;
        Self::open_inner(path, false, 1, None)
    }
    fn reject_protected_parent(path: &Path) -> Result<(), AppError> {
        let requested_parent = std::fs::canonicalize(path.parent().ok_or_else(|| err("Database has no parent"))?).map_err(err)?;
        if Self::has_protected_marker(&requested_parent)? {
            return Err(err("Protected database must be accessed through the library"));
        }
        let actual_parent = if path.exists() {
            std::fs::canonicalize(path).map_err(err)?.parent().ok_or_else(|| err("Database has no parent"))?.to_path_buf()
        } else {
            std::fs::canonicalize(path.parent().ok_or_else(|| err("Database has no parent"))?).map_err(err)?
        };
        if Self::has_protected_marker(&actual_parent)? {
            return Err(err("Protected database must be accessed through the library"));
        }
        Ok(())
    }

    fn has_protected_marker(parent: &Path) -> Result<bool, AppError> {
        for name in [".library-v2.lock", ".library-incomplete"] {
            match std::fs::symlink_metadata(parent.join(name)) {
                Ok(_) => return Ok(true),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
                Err(e) => return Err(err(e)),
            }
        }
        Ok(false)
    }

    /// Internal v2 opener: only the runtime holding the matching lifetime lease
    /// may construct this repository. Public legacy open rejects v2.
    pub(crate) fn open_protected(path: &Path, create_new: bool, lease: Arc<LibraryLease>) -> Result<Self, AppError> {
        lease.permits_database(path)?;
        if create_new && path.exists() {
            return Err(err("Protected database already exists"));
        }
        Self::open_inner(path, create_new, 2, Some(lease))
    }
    fn open_inner(path: &Path, create: bool, version_required: i64, lease: Option<Arc<LibraryLease>>) -> Result<Self, AppError> {
        let exists = path.exists();
        let conn = if create {
            Connection::open(path)
        } else {
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        }.map_err(err)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        conn.execute_batch("PRAGMA foreign_keys=ON;").map_err(err)?;
        let id: i64 = conn
            .pragma_query_value(None, "application_id", |r| r.get(0))
            .map_err(err)?;
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(err)?;
        if (exists || !create) && (id != APP_ID || version != version_required) {
            return Err(AppError::new(
                "STORAGE",
                "Unrecognized or unsupported database",
            ));
        }
        if !exists && create {
            conn.execute_batch(&format!("BEGIN IMMEDIATE; PRAGMA application_id={APP_ID}; PRAGMA user_version={version_required};
CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL CHECK(revision>=0)); INSERT INTO metadata VALUES(1,0);
CREATE TABLE maps (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE tags (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE locations (id TEXT PRIMARY KEY, map_id TEXT NOT NULL REFERENCES maps(id), position INTEGER NOT NULL, payload TEXT NOT NULL, UNIQUE(id,map_id));
CREATE TABLE recipes (id TEXT PRIMARY KEY, map_id TEXT NOT NULL REFERENCES maps(id), stand_id TEXT, land_id TEXT, position INTEGER NOT NULL, payload TEXT NOT NULL, UNIQUE(id,map_id), FOREIGN KEY(stand_id,map_id) REFERENCES locations(id,map_id), FOREIGN KEY(land_id,map_id) REFERENCES locations(id,map_id));
CREATE TABLE groups_table (id TEXT PRIMARY KEY, map_id TEXT NOT NULL REFERENCES maps(id), position INTEGER NOT NULL, payload TEXT NOT NULL, UNIQUE(id,map_id));
CREATE TABLE recipe_tags (recipe_id TEXT NOT NULL REFERENCES recipes(id), tag_id TEXT NOT NULL REFERENCES tags(id), position INTEGER NOT NULL, PRIMARY KEY(recipe_id,position));
CREATE TABLE group_tags (group_id TEXT NOT NULL REFERENCES groups_table(id), tag_id TEXT NOT NULL REFERENCES tags(id), position INTEGER NOT NULL, PRIMARY KEY(group_id,position));
CREATE TABLE group_members (group_id TEXT NOT NULL, map_id TEXT NOT NULL, position INTEGER NOT NULL, recipe_id TEXT, child_group_id TEXT, CHECK((recipe_id IS NULL) != (child_group_id IS NULL)), PRIMARY KEY(group_id,position), FOREIGN KEY(group_id,map_id) REFERENCES groups_table(id,map_id), FOREIGN KEY(recipe_id,map_id) REFERENCES recipes(id,map_id), FOREIGN KEY(child_group_id,map_id) REFERENCES groups_table(id,map_id)); COMMIT;")).map_err(err)?;
        }
        if !exists && create && version_required == 2 {
            conn.execute_batch("CREATE TABLE legacy_archive_binding (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT); INSERT INTO legacy_archive_binding VALUES(1,NULL);").map_err(err)?;
            conn.execute_batch("CREATE TABLE library_preferences (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL CHECK(revision>=0), payload TEXT NOT NULL);").map_err(err)?;
            conn.execute("INSERT INTO library_preferences VALUES(1,0,?1)", [json(&crate::application::preferences::LibraryPreferences::default())?]).map_err(err)?;
        }
        if version_required == 2 {
            // A development v2 without the capability must not silently lose settings.
            let table: Option<String> = conn.query_row("SELECT name FROM sqlite_master WHERE type='table' AND name='library_preferences'", [], |r| r.get(0)).optional().map_err(err)?;
            if table.is_none() { return Err(AppError::new("STORAGE", "Protected development library lacks preferences capability; upgrade required")); }
            load_preferences_conn(&conn)?;
            let _: Option<String> = conn.query_row("SELECT digest FROM legacy_archive_binding WHERE id=1", [], |r| r.get(0)).map_err(|_|err("Protected library lacks archive capability"))?;
        }
        // Read eagerly: a corrupt or incomplete database is never treated as an empty library.
        let repo = Self {
            conn: Mutex::new(conn),
            snapshot_cache: Mutex::new(None),
            media_dir: path
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join("media"),
            lease,
        };
        repo.load_validated()?;
        Ok(repo)
    }
}

fn cached_snapshot(
    conn: &Connection, cache: &mut Option<CachedSnapshot>, revision: u64,
) -> Result<Arc<VersionedSnapshot>, AppError> {
    // The transaction must already have read the revision, pinning its database view.
    // data_version also invalidates the cache for writes outside the repository.
    let data_version: i64 = conn.pragma_query_value(None, "data_version", |row| row.get(0)).map_err(err)?;
    if let Some(entry) = cache.as_ref() {
        if entry.data_version == data_version && entry.state.revision == revision {
            return Ok(Arc::clone(&entry.state));
        }
    }
    let state = Arc::new(load_conn(conn)?);
    *cache = Some(CachedSnapshot { data_version, state: Arc::clone(&state) });
    Ok(state)
}

fn read_rows<T: DeserializeOwned>(conn: &Connection, table: &str) -> Result<Vec<T>, AppError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id, position, payload FROM {table} ORDER BY position"
        ))
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)))
        .map_err(err)?;
    rows.enumerate().map(|(expected, row)| {
        let (id, position, payload) = row.map_err(err)?;
        if position != expected as i64 {
            return Err(err("Invalid entity order"));
        }
        let value: serde_json::Value = serde_json::from_str(&payload).map_err(err)?;
        if value.get("id").and_then(|v| v.as_str()) != Some(id.as_str()) {
            return Err(err("Entity identity does not match database row"));
        }
        serde_json::from_value(value).map_err(err)
    })
    .collect()
}
fn read_revision(conn: &Connection) -> Result<u64, AppError> {
    let revision: i64 = conn
        .query_row("SELECT revision FROM metadata WHERE id=1", [], |r| r.get(0))
        .map_err(err)?;
    if revision < 0 || revision as u64 > MAX_REV {
        return Err(err("Invalid revision"));
    }
    Ok(revision as u64)
}

fn load_conn(conn: &Connection) -> Result<VersionedSnapshot, AppError> {
    let revision = read_revision(conn)?;
    let snapshot = Snapshot {
        schema_version: 1,
        maps: read_rows(conn, "maps")?,
        tags: read_rows(conn, "tags")?,
        locations: read_rows(conn, "locations")?,
        recipes: read_rows(conn, "recipes")?,
        groups: read_rows(conn, "groups_table")?,
    };
    // Check every normalized relation against the canonical entity payload on read.
    for l in &snapshot.locations {
        let m: String = conn
            .query_row("SELECT map_id FROM locations WHERE id=?1", [&l.id], |r| {
                r.get(0)
            })
            .map_err(err)?;
        if m != l.map_id {
            return Err(err("Inconsistent location relation"));
        }
    }
    for r in &snapshot.recipes {
        let rel: (String, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT map_id,stand_id,land_id FROM recipes WHERE id=?1",
                [&r.id],
                |x| Ok((x.get(0)?, x.get(1)?, x.get(2)?)),
            )
            .map_err(err)?;
        if rel
            != (
                r.map_id.clone(),
                r.stand_location_id.clone(),
                r.land_location_id.clone(),
            )
            || tags(conn, "recipe_tags", "recipe_id", &r.id)? != r.tags
        {
            return Err(err("Inconsistent recipe relations"));
        }
    }
    for g in &snapshot.groups {
        let map: String = conn
            .query_row(
                "SELECT map_id FROM groups_table WHERE id=?1",
                [&g.id],
                |r| r.get(0),
            )
            .map_err(err)?;
        let mut stmt=conn.prepare("SELECT recipe_id,child_group_id,position FROM group_members WHERE group_id=?1 ORDER BY position").map_err(err)?;
        let rows = stmt
            .query_map([&g.id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        let expected: Vec<_> = g
            .members
            .iter()
            .enumerate()
            .map(|(position, m)| match &m.target {
                GroupTarget::Recipe { id } => (Some(id.clone()), None, position as i64),
                GroupTarget::Group { id } => (None, Some(id.clone()), position as i64),
            })
            .collect();
        if map != g.map_id
            || rows != expected
            || tags(conn, "group_tags", "group_id", &g.id)? != g.tags
        {
            return Err(err("Inconsistent group relations"));
        }
    }
    let fk: Option<String> = conn
        .query_row(
            "SELECT 'bad' FROM pragma_foreign_key_check LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if fk.is_some() {
        return Err(err("Broken database references"));
    }
    crate::domain::rules::validate_snapshot(&snapshot)?;
    media_refs(&snapshot)?;
    Ok(VersionedSnapshot {
        revision,
        snapshot,
    })
}
fn tags(conn: &Connection, table: &str, key: &str, id: &str) -> Result<Vec<String>, AppError> {
    let mut s = conn
        .prepare(&format!(
            "SELECT tag_id, position FROM {table} WHERE {key}=?1 ORDER BY position"
        ))
        .map_err(err)?;
    let rows = s.query_map([id], |r| Ok((r.get(0)?, r.get::<_, i64>(1)?))).map_err(err)?;
    rows.enumerate().map(|(expected, row)| {
        let (tag, position) = row.map_err(err)?;
        if position != expected as i64 {
            return Err(err("Invalid tag order"));
        }
        Ok(tag)
    }).collect()
}
fn load_preferences_conn(conn: &Connection) -> Result<crate::application::preferences::VersionedPreferences, AppError> {
    let (revision, payload): (i64, String) = conn.query_row("SELECT revision,payload FROM library_preferences WHERE id=1", [], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
    if revision < 0 || revision as u64 > MAX_REV { return Err(err("Invalid preferences revision")); }
    let preferences = serde_json::from_str(&payload).map_err(err)?;
    crate::application::preferences::validate(&preferences)?;
    Ok(crate::application::preferences::VersionedPreferences { revision: revision as u64, preferences })
}
impl Repository for SqliteRepository {
    fn archive_binding(&self)->Result<Option<String>,AppError> {
        if self.lease.is_none() {return Err(err("Archive capability requires protected library"));}
        let conn=self.conn.lock().map_err(err)?;
        conn.query_row("SELECT digest FROM legacy_archive_binding WHERE id=1",[],|r|r.get(0)).map_err(err)
    }
    fn load_preferences(&self) -> Result<crate::application::preferences::VersionedPreferences, AppError> {
        if self.lease.is_none() { return Err(AppError::new("PROTECTED_LIBRARY_REQUIRED", "Preferences require a protected library")); }
        let conn = self.conn.lock().map_err(err)?; load_preferences_conn(&conn)
    }
    fn load_complete(&self) -> Result<(VersionedSnapshot, crate::application::preferences::VersionedPreferences), AppError> {
        if self.lease.is_none() { return Err(AppError::new("PROTECTED_LIBRARY_REQUIRED", "Preferences require a protected library")); }
        let mut conn = self.conn.lock().map_err(err)?; let tx = conn.transaction().map_err(err)?;
        let state = load_conn(&tx)?; let prefs = load_preferences_conn(&tx)?; tx.commit().map_err(err)?; Ok((state, prefs))
    }
    fn save_preferences(&self, mut input: crate::application::preferences::SavePreferencesInput) -> Result<crate::application::preferences::VersionedPreferences, AppError> {
        let lease = self.lease.as_ref().ok_or_else(|| AppError::new("PROTECTED_LIBRARY_REQUIRED", "Preferences require a protected library"))?;
        crate::application::preferences::validate(&input.preferences)?;
        if input.expected_revision >= MAX_REV { return Err(AppError::new("CONFLICT", "Preferences revision limit reached")); }
        let _guard = lease.enter()?; let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        // Preserve the setting when an older client only saves other preferences.
        if input.preferences.image_import_mode.is_none() {
            input.preferences.image_import_mode = load_preferences_conn(&tx)?.preferences.image_import_mode;
        }
        let updated = tx.execute("UPDATE library_preferences SET revision=revision+1,payload=?1 WHERE id=1 AND revision=?2", params![json(&input.preferences)?, input.expected_revision as i64]).map_err(err)?;
        if updated != 1 { return Err(AppError::new("CONFLICT", "Preferences changed")); }
        let result = load_preferences_conn(&tx)?; tx.commit().map_err(err)?; Ok(result)
    }
    fn load(&self) -> Result<VersionedSnapshot, AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        let result = load_conn(&tx)?;
        tx.commit().map_err(err)?;
        Ok(result)
    }
    fn load_validated(&self) -> Result<Arc<VersionedSnapshot>, AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let mut cache = self.snapshot_cache.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        let revision = read_revision(&tx)?;
        let state = cached_snapshot(&tx, &mut cache, revision)?;
        tx.commit().map_err(err)?;
        Ok(state)
    }
    fn map_note_tag_references(&self, revision: u64, tag_id: &str) -> Result<Vec<crate::application::dto::MapNoteTagReference>, AppError> {
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        if read_revision(&tx)? != revision { return Err(AppError::new("CONFLICT", "Library has changed")); }
        let references = map_tools::tag_references(&tx, tag_id)?;
        tx.commit().map_err(err)?;
        Ok(references)
    }
    fn commit_tag_deletion(&self, input: &crate::application::dto::DeleteTagInput, snapshot: &Snapshot) -> Result<VersionedSnapshot, AppError> {
        self.commit_checked(input.expected_revision, snapshot, super::media::ImageValidation::Decode, |conn| {
            let actual = map_tools::tag_references(conn, &input.tag_id)?;
            crate::application::tag_deletion::check_map_note_references(input, &actual)
        })
    }
    fn commit(&self, expected_revision: u64, snapshot: &Snapshot) -> Result<VersionedSnapshot, AppError> {
        self.commit_checked(expected_revision, snapshot, super::media::ImageValidation::Decode, |_| Ok(()))
    }
}

impl SqliteRepository {
    fn commit_checked(
        &self,
        expected_revision: u64,
        snapshot: &Snapshot,
        validation: super::media::ImageValidation,
        check: impl FnOnce(&Connection) -> Result<(), AppError>,
    ) -> Result<VersionedSnapshot, AppError> {
        // A v2 write shares the same gate as publication, backup and GC.
        // The lifetime lease is acquired before SQLite can be opened.
        let _guard = self.lease.as_ref().map(|lease| lease.enter()).transpose()?;
        crate::domain::rules::validate_snapshot(snapshot)?;
        if expected_revision >= MAX_REV {
            return Err(AppError::new("CONFLICT", "Revision limit reached"));
        }
        let mut conn = self.conn.lock().map_err(err)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let current = read_revision(&tx)?;
        if current != expected_revision {
            return Err(AppError::new("CONFLICT", "Library has changed"));
        }
        check(&tx)?;
        if self.lease.is_none() && (snapshot.tags.iter().any(|t| t.color.is_some() || t.order.is_some()) || snapshot.maps.iter().any(|m| m.reference_width.is_some() || m.reference_height.is_some()) || snapshot.locations.iter().any(|l| l.suggested_technique_tag_ids.is_some() || l.incomplete_coordinate.is_some()) || snapshot.recipes.iter().any(|r| r.effects.is_some() || r.technique_detail.is_some() || r.aim.as_ref().is_some_and(|a| a.incomplete_coordinate.is_some() || a.note.is_some() || a.effect.is_some() || a.image.is_some() || a.pid.is_some()))) {
            return Err(AppError::new("PROTECTED_LIBRARY_REQUIRED", "New knowledge fields require a protected library"));
        }
        let mut cache = self.snapshot_cache.lock().map_err(err)?;
        let previous = cached_snapshot(&tx, &mut cache, current)?;
        let refs = media_refs(snapshot)?;
        if !refs.is_empty() && validation == super::media::ImageValidation::Decode {
            let store = if let Some(lease) = &self.lease {
                super::media::MediaStore::open_existing_protected(self.media_dir.clone(), lease)?
            } else {
                super::media::MediaStore::open_existing(self.media_dir.clone())?
            };
            for reference in changed_media(&previous.snapshot, snapshot) {
                store.read(reference)?;
            }
        }
        write_changes(&tx, &previous.snapshot, snapshot)?;
        tx.execute(
            "UPDATE metadata SET revision=?1 WHERE id=1",
            [expected_revision as i64 + 1],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        let committed = VersionedSnapshot {
            revision: expected_revision + 1,
            snapshot: snapshot.clone(),
        };
        if let Some(entry) = cache.as_mut() {
            entry.state = Arc::new(committed.clone());
        }
        Ok(committed)
    }
}

fn media_refs(snapshot: &Snapshot) -> Result<std::collections::BTreeMap<String, MediaRef>, AppError> {
    crate::domain::media_refs::collect_media_refs(snapshot)
        .map_err(|_| AppError::new("BACKUP", "Conflicting media metadata"))
}

fn changed_media<'a>(before: &Snapshot, after: &'a Snapshot) -> Vec<&'a MediaRef> {
    let mut changed = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |media: &'a MediaRef| {
        if seen.insert(media.hash.as_str()) {
            changed.push(media);
        }
    };
    let map_refs: HashMap<_, _> = before.maps.iter().map(|row| (row.id.as_str(), &row.background)).collect();
    for map in &after.maps {
        if let Some(media) = &map.background {
            if map_refs.get(map.id.as_str()).and_then(|old| old.as_ref()) != Some(media) {
                add(media);
            }
        }
    }
    let locations: HashMap<_, _> = before.locations.iter().map(|row| (row.id.as_str(), row)).collect();
    for row in &after.locations {
        let old = locations.get(row.id.as_str()).map(|row| row.attachments.as_slice()).unwrap_or_default();
        added_attachments(old, &row.attachments, &mut add);
    }
    let recipes: HashMap<_, _> = before.recipes.iter().map(|row| (row.id.as_str(), row)).collect();
    for row in &after.recipes {
        let old = recipes.get(row.id.as_str()).copied();
        if let Some(media) = recipe_aim_media(row) {
            if old.and_then(recipe_aim_media) != Some(media) {
                add(media);
            }
        }
        let attachments = old.map(|row| row.attachments.as_slice()).unwrap_or_default();
        added_attachments(attachments, &row.attachments, &mut add);
    }
    changed
}

fn recipe_aim_media(recipe: &Recipe) -> Option<&MediaRef> {
    recipe.aim.as_ref()?.image.as_ref()?.as_ref()
}

fn added_attachments<'a>(
    before: &[Attachment], after: &'a [Attachment], add: &mut impl FnMut(&'a MediaRef),
) {
    if before == after { return; }
    let mut available: Vec<_> = before.iter().collect();
    for attachment in after {
        if let Some(index) = available.iter().position(|old| old.media == attachment.media) {
            available.swap_remove(index);
        } else {
            add(&attachment.media);
        }
    }
}

fn sync_entities<T: PartialEq>(
    conn: &Connection,
    table: &str,
    before: &[T],
    after: &[T],
    id: impl Fn(&T) -> &str,
    mut write: impl FnMut(i64, &T, Option<&T>) -> Result<(), AppError>,
    mut remove_relations: impl FnMut(&str) -> Result<(), AppError>,
) -> Result<bool, AppError> {
    let mut previous: HashMap<_, _> = before.iter().enumerate()
        .map(|(position, row)| (id(row), (position, row))).collect();
    for (position, row) in after.iter().enumerate() {
        let old = previous.remove(id(row));
        if old != Some((position, row)) {
            write(position as i64, row, old.map(|(_, row)| row))?;
        }
    }
    let removed = !previous.is_empty();
    if removed {
        let mut delete = conn.prepare(&format!("DELETE FROM {table} WHERE id=?1")).map_err(err)?;
        for id in previous.into_keys() {
            remove_relations(id)?;
            delete.execute([id]).map_err(err)?;
        }
    }
    Ok(removed)
}

fn write_changes(conn: &Connection, before: &Snapshot, after: &Snapshot) -> Result<(), AppError> {
    // A changed map association can update both ends of a composite foreign key.
    // SQLite checks the final graph when this transaction commits.
    conn.execute_batch("PRAGMA defer_foreign_keys=ON;").map_err(err)?;
    let removed_maps = sync_entities(conn, "maps", &before.maps, &after.maps, |row| &row.id, |position, row, _| {
        conn.execute(
            "INSERT INTO maps VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET position=excluded.position,payload=excluded.payload",
            params![row.id, position, json(row)?],
        ).map_err(err)?;
        Ok(())
    }, |_| Ok(()))?;
    let removed_tags = sync_entities(conn, "tags", &before.tags, &after.tags, |row| &row.id, |position, row, _| {
        conn.execute(
            "INSERT INTO tags VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET position=excluded.position,payload=excluded.payload",
            params![row.id, position, json(row)?],
        ).map_err(err)?;
        Ok(())
    }, |_| Ok(()))?;
    sync_entities(conn, "locations", &before.locations, &after.locations, |row| &row.id, |position, row, _| {
        conn.execute(
            "INSERT INTO locations VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET map_id=excluded.map_id,position=excluded.position,payload=excluded.payload",
            params![row.id, row.map_id, position, json(row)?],
        ).map_err(err)?;
        Ok(())
    }, |_| Ok(()))?;
    let removed_recipes = sync_entities(conn, "recipes", &before.recipes, &after.recipes, |row| &row.id, |position, row, old| {
        conn.execute(
            "INSERT INTO recipes VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET map_id=excluded.map_id,stand_id=excluded.stand_id,land_id=excluded.land_id,position=excluded.position,payload=excluded.payload",
            params![row.id, row.map_id, row.stand_location_id, row.land_location_id, position, json(row)?],
        ).map_err(err)?;
        sync_tags(conn, "recipe_tags", "recipe_id", &row.id, old.map(|row| row.tags.as_slice()).unwrap_or_default(), &row.tags)
    }, |id| {
        conn.execute("DELETE FROM recipe_tags WHERE recipe_id=?1", [id]).map_err(err)?;
        Ok(())
    })?;
    sync_entities(conn, "groups_table", &before.groups, &after.groups, |row| &row.id, |position, row, old| {
        conn.execute(
            "INSERT INTO groups_table VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET map_id=excluded.map_id,position=excluded.position,payload=excluded.payload",
            params![row.id, row.map_id, position, json(row)?],
        ).map_err(err)?;
        sync_tags(conn, "group_tags", "group_id", &row.id, old.map(|row| row.tags.as_slice()).unwrap_or_default(), &row.tags)?;
        let old_members = old.map(|row| row.members.as_slice()).unwrap_or_default();
        if old_members.len() > row.members.len() {
            conn.execute("DELETE FROM group_members WHERE group_id=?1 AND position>=?2", params![row.id, row.members.len() as i64]).map_err(err)?;
        }
        for (position, member) in row.members.iter().enumerate() {
            if old.is_some_and(|group| group.map_id == row.map_id)
                && old_members.get(position).is_some_and(|previous| previous.target == member.target) {
                continue;
            }
            let (recipe, group) = match &member.target {
                GroupTarget::Recipe { id } => (Some(id), None),
                GroupTarget::Group { id } => (None, Some(id)),
            };
            conn.execute(
                "INSERT INTO group_members VALUES(?1,?2,?3,?4,?5) ON CONFLICT(group_id,position) DO UPDATE SET map_id=excluded.map_id,recipe_id=excluded.recipe_id,child_group_id=excluded.child_group_id",
                params![row.id, row.map_id, position as i64, recipe, group],
            ).map_err(err)?;
        }
        Ok(())
    }, |id| {
        conn.execute("DELETE FROM group_tags WHERE group_id=?1", [id]).map_err(err)?;
        conn.execute("DELETE FROM group_members WHERE group_id=?1", [id]).map_err(err)?;
        Ok(())
    })?;
    if removed_maps || removed_tags {
        map_tools::prune_deleted_entities(conn, removed_maps, removed_tags, &after.tags)?;
    }
    let moved_recipes = after.recipes.iter().any(|recipe| before.recipes.iter().any(|old| old.id == recipe.id && old.map_id != recipe.map_id));
    if removed_recipes || moved_recipes {
        map_tools::prune_lineup_references(conn, &after.recipes)?;
    }
    Ok(())
}

fn sync_tags(conn: &Connection, table: &str, owner: &str, id: &str, before: &[String], after: &[String]) -> Result<(), AppError> {
    if before.len() > after.len() {
        conn.execute(
            &format!("DELETE FROM {table} WHERE {owner}=?1 AND position>=?2"),
            params![id, after.len() as i64],
        ).map_err(err)?;
    }
    for (position, tag) in after.iter().enumerate() {
        if before.get(position) != Some(tag) {
            conn.execute(
                &format!("INSERT INTO {table} VALUES(?1,?2,?3) ON CONFLICT({owner},position) DO UPDATE SET tag_id=excluded.tag_id"),
                params![id, tag, position as i64],
            ).map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod protected_open_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    #[test]
    fn v2_is_created_with_lease_and_rejected_by_public_v1_open() {
        let dir = std::env::temp_dir().join(format!("cs2-protected-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&dir).unwrap();
        let lease = Arc::new(LibraryLease::acquire(&dir, true).unwrap());
        let path = dir.join("library.sqlite3");
        let repo = SqliteRepository::open_protected(&path, true, lease.clone()).unwrap();
        assert!(SqliteRepository::open_existing(&path).is_err());
        assert!(SqliteRepository::open(&path).is_err());
        assert!(repo.restore_initial(&Snapshot::default(), 0).is_err());
        drop(repo);
        drop(lease);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod knowledge_field_compatibility_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn snapshot() -> Snapshot {
        serde_json::from_value(serde_json::json!({
            "schemaVersion":1,"maps":[{"id":"m","name":"M","referenceId":"r","background":null}],
            "tags":[{"id":"t","name":"Jump","dimension":"technique"}],
            "locations":[{"id":"l","mapId":"m","name":"L","coordinate":null,"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1}],
            "recipes":[{"id":"r","mapId":"m","title":"R","kind":"smoke","side":"T","standLocationId":"l","landLocationId":null,"technique":["free text"],"aim":null,"effect":"old","text":null,"notes":null,"source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1}],"groups":[]
        })).unwrap()
    }
    #[test]
    fn shared_snapshot_is_invalidated_by_external_changes_even_at_the_same_revision() {
        let root = std::env::temp_dir().join(format!("sqlite-cached-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("library.sqlite3");
        let repo = SqliteRepository::open(&path).unwrap();
        let original = snapshot();
        repo.commit(0, &original).unwrap();
        let first = repo.load_validated().unwrap();
        assert!(Arc::ptr_eq(&first, &repo.load_validated().unwrap()));

        let observer = Connection::open(&path).unwrap();
        let mut edited = original.clone();
        edited.maps[0].name = "Changed externally".into();
        observer.execute("UPDATE maps SET payload=?1", [json(&edited.maps[0]).unwrap()]).unwrap();
        let next = repo.load_validated().unwrap();
        assert_eq!(next.revision, first.revision);
        assert_eq!(next.snapshot, edited);
        assert!(!Arc::ptr_eq(&first, &next));
        observer.execute("UPDATE locations SET payload='{}'", []).unwrap();
        assert!(repo.load_validated().is_err());
        drop((observer, repo));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn edits_touch_only_changed_rows_and_roll_back_partial_writes() {
        let root = std::env::temp_dir().join(format!("sqlite-delta-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("library.sqlite3");
        let repo = SqliteRepository::open(&path).unwrap();
        let mut original = snapshot();
        original.recipes[0].tags.push("t".into());
        repo.commit(0, &original).unwrap();

        let observer = Connection::open(&path).unwrap();
        observer.execute_batch(
            "CREATE TRIGGER keep_map BEFORE UPDATE ON maps BEGIN SELECT RAISE(ABORT, 'unrelated map'); END;
             CREATE TRIGGER keep_recipe_tag BEFORE DELETE ON recipe_tags BEGIN SELECT RAISE(ABORT, 'unrelated tag'); END;
             CREATE TRIGGER keep_recipe BEFORE DELETE ON recipes BEGIN SELECT RAISE(ABORT, 'unrelated recipe deletion'); END;"
        ).unwrap();
        let mut edited = original.clone();
        edited.recipes[0].title = "Edited".into();
        assert_eq!(repo.commit(1, &edited).unwrap().revision, 2);
        assert_eq!(repo.load().unwrap().snapshot, edited);

        observer.execute_batch(
            "DROP TRIGGER keep_map;
             CREATE TRIGGER reject_recipe BEFORE UPDATE ON recipes BEGIN SELECT RAISE(ABORT, 'injected failure'); END;"
        ).unwrap();
        let mut invalid = edited.clone();
        invalid.maps[0].name = "Tentative map edit".into();
        invalid.recipes[0].title = "Tentative recipe edit".into();
        assert!(repo.commit(2, &invalid).unwrap_err().message.contains("injected failure"));
        drop((observer, repo));
        let reopened = SqliteRepository::open_existing(&path).unwrap().load().unwrap();
        assert_eq!(reopened.revision, 2);
        assert_eq!(reopened.snapshot, edited);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn v1_rejects_partial_location_without_changing_revision() {
        let root = std::env::temp_dir().join(format!("location-position-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&root).unwrap();
        let old = SqliteRepository::open(&root.join("old.sqlite3")).unwrap();
        let original = snapshot(); old.commit(0, &original).unwrap();
        let mut partial = original.clone();
        partial.locations[0].incomplete_coordinate = Some(serde_json::from_value(serde_json::json!({"x":0.4,"y":null})).unwrap());
        assert_eq!(old.commit(1, &partial).unwrap_err().code, "PROTECTED_LIBRARY_REQUIRED");
        assert_eq!(old.load().unwrap().revision, 1);
        assert_eq!(old.load().unwrap().snapshot, original);
        drop(old); std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn v1_rejects_aim_and_reference_extensions_without_writing() {
        let root = std::env::temp_dir().join(format!("aim-gate-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&root).unwrap();
        let old = SqliteRepository::open(&root.join("old.sqlite3")).unwrap();
        let original = snapshot(); old.commit(0, &original).unwrap();
        let mut with_size = original.clone(); with_size.maps[0].reference_width = Some(None);
        assert_eq!(old.commit(1, &with_size).unwrap_err().code, "PROTECTED_LIBRARY_REQUIRED");
        let mut with_aim = original.clone();
        with_aim.recipes[0].aim = Some(serde_json::from_value(serde_json::json!({"coordinate":null,"incompleteCoordinate":{"x":0.4},"note":null})).unwrap());
        assert_eq!(old.commit(1, &with_aim).unwrap_err().code, "PROTECTED_LIBRARY_REQUIRED");
        assert_eq!(old.load().unwrap().snapshot, original);
        assert_eq!(old.load().unwrap().revision, 1);
        drop(old); std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn v1_rejects_new_fields_without_mutating_revision_and_v2_roundtrips() {
        let root = std::env::temp_dir().join(format!("knowledge-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&root).unwrap();
        let old = SqliteRepository::open(&root.join("old.sqlite3")).unwrap();
        let mut s = snapshot();
        old.commit(0, &s).unwrap();
        let wire = serde_json::to_value(&s).unwrap();
        assert!(wire["recipes"][0].get("effects").is_none());
        assert!(wire["locations"][0].get("suggestedTechniqueTagIds").is_none());
        s.recipes[0].effects = Some(vec![]);
        s.recipes[0].technique_detail = Some("detail".into());
        s.locations[0].suggested_technique_tag_ids = Some(vec!["t".into()]);
        assert_eq!(old.commit(1, &s).unwrap_err().code, "PROTECTED_LIBRARY_REQUIRED");
        assert_eq!(old.load().unwrap().revision, 1);
        assert!(old.load().unwrap().snapshot.recipes[0].effects.is_none());
        let protected_dir = root.join("protected");
        std::fs::create_dir(&protected_dir).unwrap();
        let lease = Arc::new(LibraryLease::acquire(&protected_dir, true).unwrap());
        let protected = SqliteRepository::open_protected(&protected_dir.join("library.sqlite3"), true, lease).unwrap();
        protected.commit(0, &s).unwrap();
        assert_eq!(protected.load().unwrap().snapshot, s);
        assert_eq!(protected.commit(0, &s).unwrap_err().code, "CONFLICT");
        drop(protected); drop(old);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod tag_metadata_compatibility_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    #[test]
    fn v1_rejects_explicit_null_or_value_and_v2_roundtrips_presence() {
        let root = std::env::temp_dir().join(format!("tag-compat-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&root).unwrap();
        let old = SqliteRepository::open(&root.join("old.sqlite3")).unwrap();
        let mut s: Snapshot = serde_json::from_value(serde_json::json!({"schemaVersion":1,"maps":[],"tags":[{"id":"t","name":"T","dimension":"technique"}],"locations":[],"recipes":[],"groups":[]})).unwrap();
        old.commit(0, &s).unwrap();
        for (color, order) in [(Some(None), None), (None, Some(None)), (Some(Some("not-css".into())), Some(Some(0.0)))] {
            s.tags[0].color = color; s.tags[0].order = order;
            assert_eq!(old.commit(1, &s).unwrap_err().code, "PROTECTED_LIBRARY_REQUIRED");
            assert_eq!(old.load().unwrap().revision, 1);
        }
        let dir = root.join("protected"); std::fs::create_dir(&dir).unwrap();
        let lease = Arc::new(LibraryLease::acquire(&dir, true).unwrap());
        let protected = SqliteRepository::open_protected(&dir.join("library.sqlite3"), true, lease).unwrap();
        s.tags[0].color = Some(None); s.tags[0].order = Some(Some(0.0));
        protected.commit(0, &s).unwrap();
        assert_eq!(protected.load().unwrap().snapshot, s);
        drop(protected); drop(old); std::fs::remove_dir_all(root).unwrap();
    }
}
