use super::{dto::{DeleteTagInput, MapNoteTagReference}, AppError};
use crate::domain::model::Snapshot;
use std::sync::Arc;
#[derive(Debug, Clone)]
pub struct VersionedSnapshot {
    pub revision: u64,
    pub snapshot: Snapshot,
}
pub trait Repository: Send + Sync {
    fn load(&self) -> Result<VersionedSnapshot, AppError>;
    /// A shared, validated snapshot suitable for interactive projections.
    fn load_validated(&self) -> Result<Arc<VersionedSnapshot>, AppError> {
        let state = self.load()?;
        crate::domain::rules::validate_snapshot(&state.snapshot)?;
        Ok(Arc::new(state))
    }
    fn archive_binding(&self) -> Result<Option<String>, AppError> { Err(AppError::new("UNSUPPORTED", "Archive capability unavailable")) }
    fn load_preferences(&self) -> Result<super::preferences::VersionedPreferences, AppError> { Err(AppError::new("UNSUPPORTED", "Library preferences unavailable")) }
    fn save_preferences(&self, _input: super::preferences::SavePreferencesInput) -> Result<super::preferences::VersionedPreferences, AppError> { Err(AppError::new("UNSUPPORTED", "Library preferences unavailable")) }
    /// Captures both revisions in the same read transaction for complete backups.
    fn load_complete(&self) -> Result<(VersionedSnapshot, super::preferences::VersionedPreferences), AppError> { Err(AppError::new("UNSUPPORTED", "Complete library state unavailable")) }
    fn map_note_tag_references(&self, _revision: u64, _tag_id: &str) -> Result<Vec<MapNoteTagReference>, AppError> {
        Ok(vec![])
    }
    fn commit_tag_deletion(&self, input: &DeleteTagInput, snapshot: &Snapshot) -> Result<VersionedSnapshot, AppError> {
        super::tag_deletion::check_map_note_references(input, &[])?;
        self.commit(input.expected_revision, snapshot)
    }
    /// Compare and commit atomically within the storage transaction.
    fn commit(
        &self,
        expected_revision: u64,
        snapshot: &Snapshot,
    ) -> Result<VersionedSnapshot, AppError>;
}

impl<T: Repository + ?Sized> Repository for std::sync::Arc<T> {
    fn load(&self) -> Result<VersionedSnapshot, AppError> {
        self.as_ref().load()
    }

    fn load_validated(&self) -> Result<Arc<VersionedSnapshot>, AppError> { self.as_ref().load_validated() }
    fn archive_binding(&self) -> Result<Option<String>, AppError> { self.as_ref().archive_binding() }
    fn commit(&self, expected_revision: u64, snapshot: &Snapshot) -> Result<VersionedSnapshot, AppError> { self.as_ref().commit(expected_revision, snapshot) }
    fn load_preferences(&self) -> Result<super::preferences::VersionedPreferences, AppError> { self.as_ref().load_preferences() }
    fn save_preferences(&self, input: super::preferences::SavePreferencesInput) -> Result<super::preferences::VersionedPreferences, AppError> { self.as_ref().save_preferences(input) }
    fn load_complete(&self) -> Result<(VersionedSnapshot, super::preferences::VersionedPreferences), AppError> { self.as_ref().load_complete() }
    fn map_note_tag_references(&self, revision: u64, tag_id: &str) -> Result<Vec<MapNoteTagReference>, AppError> {
        self.as_ref().map_note_tag_references(revision, tag_id)
    }
    fn commit_tag_deletion(&self, input: &DeleteTagInput, snapshot: &Snapshot) -> Result<VersionedSnapshot, AppError> {
        self.as_ref().commit_tag_deletion(input, snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    struct Memory(Mutex<VersionedSnapshot>);
    impl Repository for Memory {
        fn load(&self) -> Result<VersionedSnapshot, AppError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn commit(
            &self,
            expected: u64,
            snapshot: &Snapshot,
        ) -> Result<VersionedSnapshot, AppError> {
            let mut state = self.0.lock().unwrap();
            if state.revision != expected {
                return Err(AppError::new("CONFLICT", "Revision changed"));
            }
            state.revision += 1;
            state.snapshot = snapshot.clone();
            Ok(state.clone())
        }
    }

    #[test]
    fn arc_delegates_load_and_commit_for_concrete_and_dynamic_repositories() {
        let concrete = Arc::new(Memory(Mutex::new(VersionedSnapshot {
            revision: 0,
            snapshot: Snapshot::default(),
        })));
        let dynamic: Arc<dyn Repository> = concrete.clone();
        // Invoke the Arc implementation itself, including its unsized trait-object case.
        Repository::commit(&dynamic, 0, &Snapshot::default()).unwrap();
        assert_eq!(Repository::load(&concrete).unwrap().revision, 1);
        assert_eq!(Repository::load(&dynamic).unwrap().revision, 1);
        assert_eq!(
            Repository::commit(&dynamic, 0, &Snapshot::default())
                .unwrap_err()
                .code,
            "CONFLICT"
        );
    }
}
